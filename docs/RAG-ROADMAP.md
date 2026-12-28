# Lộ trình nâng cấp RAG — Knowledge OS

Phạm vi: tải lên & xử lý tài liệu, truy hồi (retrieval), sinh câu trả lời và hỏi đáp.
Trạng thái: `[ ]` chưa làm · `[x]` đã làm · `[~]` làm một phần / có giới hạn (xem ghi chú).

Kiến trúc hiện tại:

```
Upload ─► uploads/ + sources(status=queued) ─► BullMQ ─► worker.processSource
  parse (pdf-parse / mammoth) ─► chunkByHeading ─► insert chunks
  ─► embed (Gemini, 1 request/chunk) + extract graph (LLM, 1 request/chunk)
  ─► Neo4j ─► dedup ─► completed

Chat ─► /api/chat ─► LangGraph: classify(regex) ─► retrieve(vector + lexical + graph) ─► generate ─► JSON
```

---

## Giai đoạn 1 — Truy hồi chính xác (nền tảng)

Mục tiêu: câu hỏi tiếng Việt tự nhiên tìm đúng đoạn, không tìm thấy thì nói "không có".

- [x] **1.1 Task type cho embedding** — `RETRIEVAL_DOCUMENT` cho đoạn văn, `RETRIEVAL_QUERY`
  cho câu hỏi. Tự rơi về chế độ không có task type nếu model không hỗ trợ.
  `gemini-embedding-2` bỏ qua task type mà đọc nhiệm vụ trong chính văn bản: đoạn là
  `title: … | text: …`, câu hỏi là `task: search result | query: …`. Vector của đoạn luôn gồm
  tiêu đề tài liệu, vì phần lớn đoạn không tự nói mình thuộc chi nhánh hay năm nào.
  Đổi model hoặc cách tạo vector xong thì chạy `npm run rag:reembed -- --apply` (chỉ thay vector,
  không trích xuất lại đồ thị).
- [x] **1.2 Index vector dùng được** — `vector(3072)` vượt giới hạn 2000 chiều của HNSW.
  Dùng expression index `hnsw ((embedding::halfvec(3072)) halfvec_cosine_ops)` và truy vấn
  bằng đúng biểu thức đó → không phải đổi cột, không phải embed lại.
- [x] **1.3 Tìm kiếm từ khoá cho tiếng Việt** — BM25 trên tiêu đề + nội dung, trong bộ nhớ
  (`src/lib/rag/bm25.ts`).
  - Tính theo âm tiết và cặp âm tiết liền nhau; bỏ dấu cả hai phía → gõ không dấu vẫn khớp.
  - Tự nạp lại tài liệu nào vừa được thêm, sửa, xoá, kể cả bởi worker.
  - Thay cho `ts_rank_cd` của PostgreSQL, vốn coi "quy định" (tài liệu nào cũng có) nặng như
    "lưu trú". Cột `search_vector` vẫn còn trong CSDL nhưng không dùng nữa.
- [x] **1.4 Gộp hai thứ hạng bằng Reciprocal Rank Fusion**, trọng số bằng nhau.
- [x] **1.5 Ngưỡng liên quan** — loại đoạn có cosine thấp (`RAG_MIN_SIMILARITY`) trừ khi tìm từ khoá
  thấy trong đó ít nhất 25% câu hỏi (từ hiếm tính nặng hơn). Không còn đoạn nào → trả lời
  "không tìm thấy", không gọi LLM.
- [x] **1.6 Chỉ truy hồi tài liệu `completed`** — tránh lọt đoạn của tài liệu đang xử lý / lỗi.
- [x] **1.7 Trích dẫn trung thực** — model không trích `[#n]` nào → không gắn nguồn nào;
  loại bỏ số tham chiếu không tồn tại.

Migration: `npm run db:rag-upgrade` (idempotent, chạy được nhiều lần).

## Giai đoạn 2 — Hội thoại nhiều lượt & prompt an toàn

- [x] **2.1 Viết lại câu hỏi nối tiếp** — dùng 6 tin nhắn gần nhất để biến
  "còn điều kiện thì sao?" thành câu hỏi độc lập trước khi truy hồi (model nhẹ, JSON).
- [x] **2.2 Đưa lịch sử ngắn vào prompt trả lời.**
- [x] **2.3 Prompt cứng hơn** — ngữ cảnh đặt trong thẻ `<documents>`, chỉ dẫn bỏ qua mọi
  "lệnh" nằm trong tài liệu, yêu cầu nêu mâu thuẫn giữa các nguồn, trích dẫn bắt buộc.
- [x] **2.4 Bộ định tuyến** — trích từ khoá cho graph theo cụm 2–3 từ (bigram/trigram)
  thay cho tách theo khoảng trắng, hợp với từ ghép tiếng Việt.

## Giai đoạn 3 — Chất lượng dữ liệu đầu vào

- [x] **3.1 Chia đoạn mới**
  - Theo câu/đoạn văn, mục tiêu ~1200 ký tự (`CHUNK_TARGET_CHARS`), tối đa `CHUNK_MAX_CHARS`.
  - Overlap ~15% giữa các đoạn liền kề trong cùng mục.
  - Không cắt giữa từ; không bỏ mục ngắn (gộp vào mục kế tiếp).
  - Lưu đường dẫn tiêu đề cha (`Chương 2 › Điều 5`) vào `headingPath`, đưa vào văn bản embed.
- [x] **3.2 PDF theo trang** — tách văn bản từng trang, lưu `pageStart/pageEnd` của mỗi đoạn;
  hiển thị "tr. 12" ở trích dẫn.
- [x] **3.3 PDF scan → OCR** — trang thiếu lớp chữ được Gemini OCR (File API, lô 8 trang,
  đánh dấu `=== TRANG n ===` để giữ số trang). PDF trộn: chỉ OCR trang scan. Tắt bằng
  `ENABLE_OCR=false` → báo lỗi rõ ràng như trước. Giới hạn `OCR_MAX_PAGES` (200).
  Đã thử: PDF 3 trang (2 scan tiếng Việt + 1 có chữ) → chép đúng, 6 s.
- [x] **3.4 Pipeline nhanh & rẻ hơn**
  - `batchEmbedContents` (100 đoạn/request) + retry 429/5xx có backoff.
  - Cập nhật embedding theo lô bằng một câu `UPDATE … FROM (VALUES …)`.
  - Tái sử dụng embedding cũ cho đoạn có cùng nội dung (hash) → retry/xử lý lại gần như miễn phí.
  - Trích xuất graph có thể tắt (`ENABLE_GRAPH_EXTRACTION=false`).
- [x] **3.5 Giữ chỉnh sửa tay theo nội dung gốc** — mỗi đoạn lưu `originalHash`; khi xử lý lại,
  bản sửa tay chỉ được khôi phục vào đoạn có cùng nội dung gốc (không theo `chunkIndex`).
- [x] **3.6 Kiểm tra upload** — giới hạn dung lượng (`MAX_UPLOAD_MB`), kiểm tra magic bytes
  PDF/DOCX, chặn tải trùng nội dung (SHA-256), sửa thông báo lỗi.
- [x] **3.7 Dedup dùng index** — truy vấn bằng biểu thức halfvec để tận dụng HNSW.

## Giai đoạn 4 — Trải nghiệm hỏi đáp

- [x] **4.1 Streaming (SSE)** — chữ hiện dần, bỏ timeout 30 s cứng, nút **Dừng**.
- [x] **4.2 Rerank** — lấy ~24 ứng viên, LLM nhẹ đọc trọn từng đoạn và chấm điểm 0–3, giữ top 6
  (`RAG_RERANK=true`). Đoạn LLM quên chấm giữ nguyên chỗ. Model chính lỗi, hết lượt hoặc quá 5 s
  chưa xong thì hỏi thêm model kế tiếp trong `GEMINI_BACKGROUND_MODELS`; quá 10 s → dùng thứ tự RRF.
- [x] **4.3 Gom đoạn trùng** — bỏ đoạn gần giống nhau trong cùng một tài liệu. Giữa hai tài liệu
  thì giữ cả hai: quy định của hai chi nhánh có khi chỉ khác nhau một con số.

## Giai đoạn 5 — Đo lường

- [x] **5.1 Lưu vết truy hồi** — mỗi câu trả lời lưu câu hỏi đã viết lại, route, danh sách
  chunk + điểm (`messages.retrieval`).
- [x] **5.2 Phản hồi 👍/👎** — `messages.feedback`, API `PATCH /api/chat/messages/:id`.
- [x] **5.3 Script đánh giá** — `npm run eval:rag` đọc `eval/questions.json`,
  đo hit@k theo tài liệu, điều khoản và giá trị kỳ vọng. Vector câu hỏi được giữ trong
  `eval/vectors.jsonl` nên chạy lại không tốn hạn mức; `--no-rerank` đo riêng phần tìm kiếm.

## Giai đoạn 6 — Ổn định khi chạy thật (phát hiện qua kiểm thử end-to-end)

- [x] **6.1 Lọc từ khoá chặt hơn** — một từ phổ biến ("liên quan") không được kéo đoạn không
  liên quan vào; nay lọc theo độ phủ có tính độ hiếm của từ (mục 1.5).
- [x] **6.2 Neo4j không bắt buộc** — mất kết nối Neo4j không còn làm tài liệu "failed";
  kiểm tra kết nối trước khi trích xuất (không tốn lượt LLM), truy hồi bỏ qua graph 5 phút.
- [x] **6.3 Timeout & ngắt mạch model** — timeout 20 s (tới phản hồi đầu) cho model trả lời, 10 s cho
  rewrite/rerank; model chính lỗi → dùng model dự phòng 5, 10, 20… phút (tối đa 60) (132 s → ~5 s/câu).
- [x] **6.4 Khôi phục chỉnh sửa tay cũ an toàn** — chỉnh sửa chưa có `originalHash` chỉ được
  khôi phục theo số thứ tự khi nội dung còn tương đồng (độ dài ±60%, ≥ 70% từ trùng).
- [x] **6.5 Dedup bỏ qua khi không có tài liệu khác** — 4 s → 0,5 s với kho một tài liệu.
- [x] **6.6 Dọn dẹp** — dựng lại đoạn 0 bị chép đè (giữ chỉnh sửa mã SV), chuyển file nháp
  của trang chat ra ngoài repo, sửa lỗi kiểu (`mammoth.convertToMarkdown`, script Neo4j).
  Typecheck + lint toàn dự án sạch.

## Giai đoạn 7 — Rà soát toàn hệ thống

- [x] **7.1 Gán tiêu đề khi gộp mục ngắn** — trước đây đoạn gộp mang tiêu đề của mục *cuối*
  (nội dung "Chương 1" bị gắn "Chương 3"). Nay mỗi câu nhớ mục gốc; đoạn lấy tiền tố chung.
- [x] **7.2 Nhận tiêu đề đánh số** (`1. Đặt vấn đề`, `2.3 Kiến trúc`) — ngắn, viết hoa,
  không có dấu `:`; mục liệt kê dài không bị nhận nhầm.
- [x] **7.3 DOCX** — bỏ ký tự escape Markdown của mammoth (`công ty\.`).
- [x] **7.4 Chỉnh sửa tay khớp mờ** — khi ranh giới đoạn thay đổi, chỉnh sửa được gán lại cho
  đoạn có nội dung tương đồng thay vì mất.
- [x] **7.5 Lưu chỉnh sửa giữ tiêu đề** — trước đây nội dung lưu mất dòng tiêu đề (mất ngữ cảnh
  khi tìm kiếm) và trình sửa không tách được đường dẫn `A › B`. Helper chung `chunk-text.ts`.
- [x] **7.6 Xoá tài liệu khi Neo4j tắt** — trước đây lỗi 500; nay xoá DB trước, graph best-effort.
- [x] **7.7 Chống dò mật khẩu** — 5 lần sai / 15 phút / email (bộ nhớ trong tiến trình).
- [x] **7.8 Hiển thị Markdown trong câu trả lời** — in đậm, `code`, gạch đầu dòng, tiêu đề.
- [x] **7.9 Model chính quá tải** — timeout phản hồi đầu 20 s; thời gian né tăng dần.
- [x] **7.10 Kiểm thử trình duyệt** — đăng nhập, streaming, trích dẫn → bảng nguồn, 👍 lưu DB,
  câu hỏi nối tiếp, nút Dừng, các trang Tổng quan/Tài liệu/Quản trị/Tài khoản.

Còn mở: giới hạn đăng nhập dùng Redis khi chạy nhiều server; độ trễ ~1–3 s/request
do Neon ở us-east (cân nhắc region gần hơn).

---

## Biến môi trường mới

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `EMBED_TASK_TYPES` | `true` | Gửi task type cho embedding (`gemini-embedding-2` không dùng) |
| `RAG_MIN_SIMILARITY` | `0.45` | Ngưỡng cosine tối thiểu |
| `RAG_TOP_K` | `6` | Số đoạn đưa vào prompt |
| `RAG_RERANK` | `true` | Bật rerank bằng LLM |
| `CHUNK_TARGET_CHARS` | `1200` | Kích thước đoạn mục tiêu |
| `CHUNK_OVERLAP_CHARS` | `180` | Độ chồng lấn |
| `ENABLE_GRAPH_EXTRACTION` | `true` | Trích xuất thực thể cho Neo4j |
| `MAX_UPLOAD_MB` | `25` | Dung lượng upload tối đa |
| `ENABLE_OCR` | `true` | OCR trang PDF scan bằng Gemini |
| `OCR_MAX_PAGES` | `200` | Số trang OCR tối đa mỗi tài liệu |
| `GEMINI_OCR_MODEL` | = `GEMINI_EXTRACT_MODEL` | Model dùng cho OCR |

## Triển khai

1. `npm run db:rag-upgrade` — **chạy trước**: tạo extension `unaccent`, hàm `immutable_unaccent`,
   cột `search_vector`, index GIN + HNSW (halfvec), cột `sources.content_hash`,
   `messages.retrieval`, `messages.feedback`. Idempotent.
   (`db:push` chạy trước sẽ lỗi vì cột sinh tự động cần `immutable_unaccent`.)
2. `npm run db:push` — đồng bộ phần còn lại; lẽ ra không còn thay đổi nào.
3. Khởi động lại worker (`npm run worker`) và dev server.
4. Tài liệu cũ vẫn tìm được ngay. Chạy `npm run rag:reembed -- --apply` để tạo lại vector kiểu cũ;
   chỉ bấm "Xử lý lại" khi cần chia đoạn lại hoặc trích xuất lại đồ thị.
5. Đánh giá: copy `eval/questions.example.json` → `eval/questions.json`, điền câu hỏi thật,
   chạy `npm run eval:rag`.

Đã kiểm chứng (dry-run trong transaction + ROLLBACK trên Neon): migration SQL, truy vấn
từ khoá không dấu, truy vấn halfvec, batch UPDATE embedding. Chưa chạy end-to-end vì
migration chưa được áp dụng.

## Để sau

- Giữ cấu trúc bảng (DOCX → markdown table đã có; PDF chưa).
- Cross-encoder rerank chuyên dụng thay LLM.
- Bộ câu hỏi đánh giá thật từ người dùng (lấy từ các câu 👎).

## Giai đoạn 8 — Khớp với đề cương đồ án

- [x] **8.1 Định tuyến 3 chiến lược thật** (đóng góp 1) — bộ phân loại theo luật trên dạng câu hỏi
  (tra cứu sự kiện ↔ quan hệ/tổng hợp), chuẩn hoá Unicode NFC. Mọi route tìm đoạn bằng ngữ nghĩa +
  từ khoá; `graph` và `hybrid` đưa thêm thực thể, quan hệ và cộng đồng của đồ thị vào ngữ cảnh trả lời.
  Đồ thị không còn góp thứ hạng đoạn: trên 114 câu nó không tìm thêm được đoạn đúng nào mà đẩy đoạn
  đúng xuống. Khi ép `mode` để thí nghiệm, đoạn do đồ thị tìm được nối vào cuối danh sách ứng viên.
- [x] **8.2 Đồ thị nối được nhiều tài liệu** — trước đây mỗi thực thể là node riêng theo đoạn,
  không có cạnh giữa các đoạn ⇒ duyệt đồ thị không ra khỏi một đoạn. Nay có node `Concept`
  dùng chung (`INSTANCE_OF`); duyệt: thực thể khớp (0 bước) → cùng khái niệm ở đoạn/tài liệu khác
  (1) → thực thể có quan hệ (2). Trọng số kiểu IDF, khớp nguyên từ. `db:rag-upgrade` nối graph cũ.
- [x] **8.3 Phát hiện mâu thuẫn bằng quan hệ nghịch trong đồ thị** (đóng góp 2) — trích xuất
  sự kiện (chủ thể, thuộc tính, giá trị) → node `Subject`/`Fact`; ứng viên = cùng chủ thể +
  thuộc tính, khác giá trị, khác tài liệu (1 truy vấn Cypher); LLM xác nhận theo lô 20 cặp.
  Lưu `conflict_flags`, cạnh `CONFLICTS_WITH`. Bật mặc định. Thay cách cũ so từng cặp đoạn bằng LLM.
- [x] **8.4 Hiển thị mâu thuẫn/trùng lặp** — trang Quản trị và trang tài liệu (có tên, link;
  chỉ hiện khi người xem có quyền với cả hai tài liệu).
- [x] **8.5 Cảnh báo mâu thuẫn trong câu trả lời** — bước `conflicts` trong LangGraph đưa đoạn đối lập
  vào ngữ cảnh + thẻ `<conflict>`; câu trả lời nêu cả hai giá trị kèm trích dẫn.
- [x] **8.6 Đánh giá định lượng** (kết quả 6) — `npm run eval:rag -- --modes=vector-only,vector,graph,hybrid,auto`
  (hit@1/3/k, MRR, p50/p95, theo loại câu hỏi, lưu JSON); `npm run bench:pipeline` (thời gian
  từng bước theo kích thước tài liệu, CSV); `npm run test:permissions` (không rò rỉ quyền);
  `npm run test:graph` (đồ thị không mất dữ liệu khi xoá, chạy lại, LLM hoặc Neo4j hỏng; cần
  `docker compose -f docker-compose.test.yml up -d --wait` trước).

Kết quả trên 114 câu (28/12/2026): `docs/KIEM-THU-HIEU-NANG.md`, mục 5.

Kết quả đầu tiên, với cách tìm cũ (1 tài liệu thật, 15 câu hỏi — quá nhỏ để kết luận về graph):

| Cấu hình | hit@1 | hit@3 | MRR |
|---|---|---|---|
| vector-only (baseline) | 60.0% | 93.3% | 0.750 |
| auto (Hybrid RAG đầy đủ) | 66.7% | 93.3% | 0.806 |

Kiểm thử mâu thuẫn: 2 quy chế (2024/2025) → phát hiện đúng 2/2 mâu thuẫn, 0 báo nhầm.
Kiểm thử phân quyền: 6 người dùng, 158 phép kiểm tra, 0 rò rỉ.
