# Triển khai nội bộ (self-hosted)

Ngoài chế độ mặc định dùng Gemini API, hệ thống có thể chạy **hoàn toàn trên máy chủ của doanh nghiệp**: tài liệu, câu hỏi, câu trả lời và vector đều không rời khỏi mạng nội bộ. Hai chế độ dùng chung một mã nguồn, chỉ khác biến môi trường `LLM_PROVIDER`.

| Thành phần | Chế độ cloud (mặc định) | Chế độ nội bộ |
|---|---|---|
| Sinh câu trả lời | Gemini 3.5 Flash-Lite | Ollama · `qwen2.5:3b` (hoặc `qwen2.5:7b` nếu đủ RAM) |
| Trích xuất thực thể, viết lại câu hỏi, rerank, kiểm tra mâu thuẫn | Gemini 3.5 Flash-Lite | Ollama · `qwen2.5:3b` |
| Embedding | `gemini-embedding-2` | Ollama · `bge-m3` (đa ngôn ngữ, có tiếng Việt) |
| OCR PDF scan | Gemini | Tắt (xem Hạn chế) |
| PostgreSQL + pgvector, Redis, Neo4j | Tự cài / AuraDB | Container trong cùng stack |

## Kiến trúc

```
Trình duyệt (LAN) ──► web (Next.js :3000) ──► PostgreSQL/pgvector
                          │                 ├► Neo4j Community
                          │                 └► Ollama (LLM + embedding)
                          └► Redis/BullMQ ──► worker (parse, chunk, embed, graph)
```

Tất cả nằm trong `docker-compose.selfhost.yml`; chỉ cổng web (và Neo4j Browser trên `127.0.0.1`) được mở ra ngoài.

## Cài đặt

Yêu cầu: Docker, tối thiểu 16 GB RAM và khoảng 20 GB ổ đĩa (model khoảng 3–8 GB). Với máy 16 GB dùng `qwen2.5:3b`; `qwen2.5:7b` cần từ 24 GB RAM hoặc GPU (trên máy thử 16 GB, nạp model 7B làm Docker Desktop hết bộ nhớ và khởi động lại). GPU NVIDIA là không bắt buộc nhưng giúp trả lời nhanh hơn nhiều; bỏ chú thích khối `deploy` của dịch vụ `ollama` để bật GPU.

```powershell
Copy-Item .env.selfhost.example .env.selfhost
```

Điền `AUTH_SECRET` (chuỗi ngẫu nhiên dài) và đổi mật khẩu PostgreSQL/Neo4j trong `.env.selfhost`, rồi chạy:

```powershell
docker compose -f docker-compose.selfhost.yml --env-file .env.selfhost up -d --build
```

Lần chạy đầu sẽ tải model (vài phút đến vài chục phút tùy mạng). Sau đó có thể ngắt Internet hoàn toàn. Thứ tự khởi động tự động:

1. `postgres`, `redis`, `neo4j`, `ollama` khởi động và qua healthcheck.
2. `ollama-pull` tải model một lần (lưu trong volume `ollamadata`).
3. `setup` tạo bảng, index HNSW/GIN và tài khoản mẫu (chỉ khi chưa có người dùng, nên không ghi đè mật khẩu đã đổi).
4. `web` và `worker` chạy.

Truy cập `http://<IP-máy-chủ>:3000` và đăng nhập `admin@local / admin123`, **đổi mật khẩu ngay**. Đặt `AUTH_URL` thành địa chỉ người dùng thực sự truy cập.

Kiểm tra trạng thái:

```powershell
docker compose -f docker-compose.selfhost.yml ps
```

```powershell
docker compose -f docker-compose.selfhost.yml logs -f worker
```

## Chuyển đổi cloud ⇄ local

Chỉ cần sửa một dòng `LLM_PROVIDER` trong file env tương ứng:

| Bản chạy | File | Lệnh áp dụng |
|---|---|---|
| Docker (cổng 3200) | `.env.selfhost` | `docker compose -f docker-compose.selfhost.yml --env-file .env.selfhost up -d` |
| Dev (cổng 3000) | `.env` | Khởi động lại `npm run dev` và `npm run worker` |

- `LLM_PROVIDER=local`: dùng Ollama. Bản dev gọi Ollama của stack Docker qua `127.0.0.1:11434`.
- `LLM_PROVIDER=gemini`: dùng Gemini, cần `GEMINI_API_KEY`; bật OCR cho PDF scan.
- Sau khi đổi, vào **Quản trị → Model AI**: khung này cho biết bao nhiêu tài liệu còn vector của model cũ và có nút **"Xử lý lại N tài liệu"**. Nhanh hơn, và không trích xuất lại đồ thị: `npm run rag:reembed -- --apply` chỉ thay vector. Từng tài liệu cũng có nút **"Xử lý lại"** ở góc phải tiêu đề trang chi tiết (admin hoặc người tải lên).
- Mỗi đoạn lưu tên model đã tạo vector (`embeddingModel`), nên khi xử lý lại, vector chỉ được dùng lại nếu cùng model; đổi model thì tạo mới toàn bộ. Các đoạn đã sửa tay vẫn được giữ.

## Chạy chế độ nội bộ mà không dùng Docker

Cài [Ollama](https://ollama.com), tải model rồi thêm vào `.env`:

```
LLM_PROVIDER=local
LOCAL_LLM_URL=http://localhost:11434/v1
LOCAL_CHAT_MODEL=qwen2.5:7b
LOCAL_EXTRACT_MODEL=qwen2.5:3b
LOCAL_EMBEDDING_MODEL=bge-m3
```

`LOCAL_LLM_URL` nhận bất kỳ máy chủ nào theo chuẩn API OpenAI (vLLM, LM Studio, llama.cpp server), nên có thể chuyển sang máy chủ GPU riêng mà không sửa mã.

## Cách hoạt động trong mã nguồn

- `src/lib/llm/local.ts`: bộ chuyển đổi gọi `/chat/completions` (kể cả stream và chế độ JSON) và `/embeddings`, trả về đúng dạng mà các bước RAG đang dùng với Gemini.
- `src/lib/llm/gemini.ts`: `extractModel()`, `answerModel()`, `embeddingModel()` chọn nhà cung cấp theo `LLM_PROVIDER`; các bước khác (pipeline, router, rerank, conflict) không thay đổi.
- Vector của `bge-m3` có 1024 chiều, được **đệm số 0 lên 3072** để vừa cột `vector(3072)`. Phần đệm không làm thay đổi độ tương đồng cosine, nên không cần đổi schema hay index.
- Model nội bộ có thời gian chờ trả lời 120 giây (so với 20 giây với Gemini) để tính cả lúc nạp model vào bộ nhớ.

## Lưu ý vận hành

- **Đổi nhà cung cấp phải xử lý lại toàn bộ tài liệu**: vector Gemini và vector bge-m3 không so sánh được với nhau. Dùng nút xử lý lại hàng loạt trong trang Quản trị.
- Sao lưu: dữ liệu nằm trong các volume `pgdata`, `neo4jdata`, `uploads`. Ví dụ sao lưu PostgreSQL:

```powershell
docker compose -f docker-compose.selfhost.yml exec postgres pg_dump -U postgres knowledge_os > backup.sql
```

## Kết quả chạy thử (máy 16 GB RAM, 12 CPU, không GPU)

| Hạng mục | Kết quả |
|---|---|
| Khởi động stack | 6 dịch vụ chạy ổn định, `setup` tạo bảng/index/tài khoản tự động |
| Nạp tài liệu Markdown 2 đoạn | 48 giây (embedding `bge-m3` 2,3 giây; trích xuất đồ thị `qwen2.5:3b` 44 giây) |
| Đồ thị Neo4j | 8 Entity, 7 Concept, 16 Fact, 2 Subject |
| Câu hỏi sự kiện ("nghỉ phép bao nhiêu ngày…") | Đúng, có trích dẫn, định tuyến `vector`, khoảng 20–30 giây |
| Câu hỏi quan hệ ("phòng ban nào chịu trách nhiệm…") | Định tuyến `graph`, truy hồi đúng đoạn chứa Điều 3, nhưng model 3B trả lời sót thông tin |

Kết luận: hạ tầng và pipeline chạy hoàn toàn nội bộ; chất lượng câu trả lời phụ thuộc kích thước model, nâng cấp phần cứng (GPU hoặc RAM để dùng model 7B–14B) là hướng cải thiện trực tiếp.

## Hạn chế

- OCR cho PDF scan tắt ở chế độ nội bộ (cần model thị giác). Hướng mở rộng: Tesseract (`vie`) hoặc model `qwen2.5vl`.
- Trên máy chỉ có CPU, mỗi câu trả lời mất khoảng 10–60 giây; trích xuất đồ thị khi nạp tài liệu chậm hơn đáng kể so với Gemini. Các bước phụ (viết lại câu hỏi, rerank) có thời gian chờ 10 giây và tự bỏ qua nếu quá hạn, nên truy hồi vẫn hoạt động.
- Chất lượng trích xuất thực thể/sự kiện của model 3B–7B thấp hơn Gemini; nên chạy `npm run eval:rag` ở cả hai chế độ và đưa so sánh vào báo cáo.
