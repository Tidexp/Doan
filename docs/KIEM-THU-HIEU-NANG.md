# Kiểm thử hiệu năng và chất lượng – bản web

Ngày đo: 29/11/2026 · Môi trường: dịch vụ cloud miễn phí (Neon Postgres – Mỹ, Upstash Redis, Neo4j Aura, Gemini API free tier) · Máy chạy: Windows, mạng gia đình.

Kết luận chính: sau tối ưu, 15 tài liệu xử lý xong trong 96 s thay vì 147 s, **100% đoạn có dữ liệu đồ thị** (trước: 45%), số lượt gọi LLM trích xuất giảm 86%, và phát hiện mâu thuẫn từ **0% lên 90–100% độ chính xác**. Giới hạn còn lại là hạn mức của gói miễn phí (1 000 embedding/ngày ≈ 1 000 đoạn ≈ 90 tài liệu cỡ trung bình/ngày).

## 1. Bộ dữ liệu kiểm thử

Sinh bằng `scripts/bench/gen_corpus.py` (có seed, chạy lại cho kết quả giống hệt), đáp án nằm sẵn trong `eval/questions-bench.json` và `eval/bench-truth.json`.

| Thành phần | Số lượng | Mục đích |
| --- | --- | --- |
| 12 quy chế × 3 chi nhánh (Hà Nội, Đà Nẵng, TP.HCM) | 36 tài liệu | Cùng mẫu, khác giá trị: **không** phải mâu thuẫn |
| 5 quy định toàn công ty × 2 phiên bản (2024, 2025) | 10 tài liệu | Mỗi cặp đổi 2 giá trị: 10 mâu thuẫn thật |
| Sổ tay nhân viên của 2 công ty con (~90 Điều) | 2 tài liệu | Tài liệu dài (~90 đoạn, PDF) |
| Bản sao định dạng khác | 4 tài liệu | 4 cặp trùng lặp thật |
| **Tổng** | **52 tài liệu, 543 Điều, 563 đoạn** | 17 DOCX · 19 Markdown · 16 PDF (Word xuất) |
| Câu hỏi có đáp án | 114 | factual, relational, version |

Nạp theo 3 đợt (15 / 20 / 17 tài liệu) bằng `scripts/bench/ingest.ts`, đi đúng đường của API tải lên.

## 2. Vấn đề phát hiện và cách sửa

| # | Vấn đề (đo được) | Nguyên nhân | Cách sửa |
| --- | --- | --- | --- |
| 1 | 39–55% đoạn **mất dữ liệu đồ thị**, không cảnh báo | Gemini free tier: 15 lượt/phút; pipeline gọi 1 lượt/đoạn, 6 song song; lỗi 429 bị bỏ qua | Bộ giới hạn tốc độ theo cửa sổ 1 phút + thử lại theo `retryDelay` của Gemini (`src/lib/llm/limit.ts`); ghi số đoạn lỗi vào nhật ký |
| 2 | 1 lượt gọi LLM cho mỗi đoạn | Thiết kế trích xuất theo đoạn | Gộp nhiều đoạn (~6 000 ký tự) vào một lượt gọi; đoạn thiếu trong kết quả được gọi lại riêng |
| 3 | Dedup 3,4 s/tài liệu | 1 truy vấn HNSW cho mỗi đoạn, mỗi truy vấn ~250 ms đi-về tới Mỹ | Một truy vấn `LATERAL` cho cả tài liệu |
| 4 | Embedding và trích xuất chạy nối tiếp | Thứ tự bước cố định | Chạy song song hai nhánh; dedup song song với nhánh đồ thị; ghi nhật ký không chặn |
| 5 | Tài liệu chỉ tìm được khi xong *mọi* bước (vài phút khi hết hạn mức) | Truy hồi chỉ nhận `completed` | Nhận cả `vector_ready`, `graph_ready` |
| 6 | 5/20 tài liệu đợt 2 **lỗi hẳn** | Hạn mức embedding 100 nội dung/phút (mỗi đoạn trong lô tính 1); thử lại cố định 1–4 s trong khi Gemini yêu cầu 8–56 s | Giới hạn embedding theo trọng số lô, thử lại theo `retryDelay` |
| 7 | **11/11 cờ mâu thuẫn là báo nhầm** (lỗi có từ trước) | (a) mô hình liệt kê mọi cặp vào mảng `conflicts`, kể cả cặp nó kết luận "không mâu thuẫn"; (b) bộ xác nhận không biết tài liệu thuộc chi nhánh/công ty nào; (c) ghi kết luận trước lý do nên tự mâu thuẫn | Bắt trả `scope_a → scope_b → same_scope → reason → conflict` cho từng cặp; đưa tiêu đề + đoạn mở đầu mỗi tài liệu vào prompt; loại thuộc tính "năm ban hành/hiệu lực" |
| 8 | Sót mâu thuẫn do LLM đặt tên khác nhau ("du lịch hằng năm / ngân sách" vs "du lịch / ngân sách hằng năm") | Ứng viên đòi khớp đúng chủ thể + thuộc tính | Thêm `topicKey` = tập từ đã sắp xếp; có index và backfill (`npm run db:rag-upgrade`) |
| 9 | 15 cặp tài liệu bị báo trùng lặp sai | Embedding gần như không phân biệt số ("15 MB" vs "45 MB" giống 0,92) | Chỉ tính trùng khi cùng các con số và ≥ 80% từ chung |
| 10 | Đánh giá hỏng khi hết hạn mức mà vẫn chạy tiếp | Lỗi tìm kiếm vector bị nuốt | Đánh giá dừng và lưu kết quả sau mỗi chế độ; cache vector câu hỏi (giảm một nửa hạn mức khi đánh giá nhiều chế độ) |

## 3. Kết quả xử lý tài liệu

Cùng 15 tài liệu đợt 1 (107 đoạn), 2 tài liệu song song, cùng trạng thái kho ban đầu. "Trước" chạy mã của commit `67c6271` trong git worktree riêng.

| Chỉ số | Trước | Sau sửa 1–3 | Sau sửa 1–5 |
| --- | --- | --- | --- |
| Tổng thời gian | 147,3 s | 108,9 s | **96,1 s** (−35%) |
| Đoạn có dữ liệu đồ thị | 48/107 (45%) | 107/107 | **107/107 (100%)** |
| Lượt gọi LLM trích xuất | 107 | 15 | **15** (−86%) |
| Dedup trung bình / tài liệu | 3 387 ms | 617 ms | **600 ms** (−82%) |
| Trung vị tới khi tìm kiếm được | (chờ xong mọi bước) | – | **4,8 s** |

Đợt 3 (17 tài liệu, 132 đoạn, 4 tài liệu song song): 138,9 s, 0 lỗi, độ phủ đồ thị 100%, 17 lượt gọi trích xuất, trung vị 4,5 s tới khi tìm được. Kho cuối: 56 tài liệu, 563 đoạn.

Thời gian còn lại chủ yếu là chờ mạng (~250 ms mỗi lượt đi-về tới Neon ở Mỹ, ~180 ms tới Neo4j) và chờ hạn mức Gemini; đặt CSDL gần máy chủ (hoặc bản Docker nội bộ) sẽ giảm thêm.

## 4. Chất lượng phát hiện mâu thuẫn và trùng lặp

Chấm bằng `npx tsx scripts/bench/quality.ts` trên 52 tài liệu.

| Chỉ số | Trước | Sau |
| --- | --- | --- |
| Mâu thuẫn – precision | 0% (11/11 cờ nhầm, đợt 1) | **90–100%** (lần cuối: 7/7) |
| Mâu thuẫn – recall | – | **70–80%** (7–8 trên 10) |
| Trùng lặp – bản sao tìm đúng | – | **4/4** |
| Trùng lặp – cặp báo nhầm | 15 | **1** |

Recall dao động giữa các lần chạy vì mô hình flash-lite không cho kết luận ổn định.

## 5. Độ chính xác truy hồi

Đo ngày 28/12/2026, 114 câu, trên bản sao của CSDL (56 tài liệu, 563 đoạn). Một đoạn chỉ được tính là đúng khi đúng tài liệu, đúng điều khoản và có giá trị của đáp án. Sau khi thay 563 vector trên Neon, đo lại hai cấu hình tắt rerank trên dữ liệu thật ra đúng các số trong bảng.

| Cấu hình | hit@1 | hit@3 | hit@6 | MRR |
| --- | --- | --- | --- | --- |
| Trước · chỉ vector | 41,2% | 60,5% | 87,7% | 0,547 |
| Trước · tự động, tắt rerank | 11,4% | 23,7% | 40,4% | 0,204 |
| Trước · tự động, có rerank (99/114 câu rerank được) | 76,3% | 80,7% | 84,2% | 0,792 |
| **Sau · chỉ vector** | 96,5% | 99,1% | 100% | 0,980 |
| **Sau · tự động, tắt rerank** | **97,4%** | **100%** | **100%** | **0,987** |
| **Sau · tự động, có rerank** (106/114 câu rerank được) | **100%** | **100%** | **100%** | **1,000** |

Tác dụng của từng thay đổi, thêm lần lượt (chế độ tự động, tắt rerank):

| Thay đổi | hit@1 | hit@3 | hit@6 | MRR |
| --- | --- | --- | --- | --- |
| Vector gồm tiêu đề tài liệu, câu hỏi theo mẫu của `gemini-embedding-2` | 15,8% | 34,2% | 55,3% | 0,278 |
| Từ khoá xếp hạng bằng BM25 thay cho `ts_rank_cd` | 87,7% | 100% | 100% | 0,937 |
| Chỉ lọc đoạn trùng trong cùng một tài liệu | 86,8% | 100% | 100% | 0,931 |
| Đồ thị không còn góp thứ hạng đoạn | 97,4% | 100% | 100% | 0,987 |

Lọc trùng làm hit@1 giảm 1 câu, nhưng giữ lại đủ các chi nhánh khi câu hỏi không nêu chi nhánh nào.

**Giới hạn:** câu hỏi do cùng một bộ sinh với tài liệu nên dùng gần đúng từ ngữ của văn bản, và kết quả đã gần chạm trần. Bộ này không đủ để so các cấu hình tốt với nhau.

Chạy lại không tốn lượt gọi LLM (vector câu hỏi được giữ trong `eval/vectors.jsonl`):

```
npm run eval:rag -- eval/questions-bench.json --no-rerank
npx tsx scripts/bench/answer-latency.ts 20
```

## 6. Hạn mức gói miễn phí – năng lực tối đa

| Hạn mức Gemini (free tier) | Giá trị | Ý nghĩa |
| --- | --- | --- |
| gemini-3.5-flash-lite | 15 lượt/phút | Trích xuất ~6 đoạn/lượt ⇒ ~90 đoạn/phút |
| gemini-embedding-2 | 100 nội dung/phút | ~100 đoạn/phút |
| gemini-embedding-2 | **1 000 nội dung/ngày** | Nút thắt: ~1 000 đoạn ≈ 90 tài liệu cỡ trung bình mỗi ngày, tính cả embedding câu hỏi |

Cấu hình tương ứng trong `.env`: `GEMINI_EXTRACT_RPM=14`, `GEMINI_EMBED_RPM=95`, `WORKER_CONCURRENCY` (mặc định 2).

## 7. Cách chạy lại

```
python -I scripts/bench/gen_corpus.py          # sinh bộ tài liệu + đáp án
npx tsx scripts/bench/ingest.ts --wave=1       # nạp từng đợt (1, 2, 3) và đo
npx tsx scripts/bench/quality.ts               # chấm mâu thuẫn / trùng lặp
npx tsx scripts/bench/ingest.ts --clean        # xoá toàn bộ tài liệu kiểm thử
```
