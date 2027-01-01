# Knowledge OS

Kho tài liệu nội bộ biết trả lời: nhân viên hỏi bằng tiếng Việt, hệ thống trả lời từ tài liệu của công ty và chỉ ra đúng đoạn nguồn. Đây là đồ án tốt nghiệp, trọng tâm là GraphRAG.

## Làm được gì

- **Hỏi đáp có nguồn.** Bấm vào số trích dẫn để mở đúng đoạn của tài liệu. Câu hỏi so sánh nhiều chi nhánh hoặc nhiều năm được trả lời bằng bảng.
- **Phát hiện mâu thuẫn và trùng lặp** giữa các tài liệu. Quản lý chọn bản đúng, các câu trả lời sau dùng giá trị đó.
- **Câu hỏi toàn kho** được trả lời từ báo cáo của từng cộng đồng chủ đề trong đồ thị tri thức (thuật toán Leiden phân cấp).
- **Phân quyền theo phòng ban**, áp cho cả đoạn văn, đồ thị và báo cáo cộng đồng.
- **Nhận PDF (kể cả bản scan), DOCX, Markdown, TXT**, tải lên từ máy hoặc từ Google Drive.
- **Hai cách chạy:** dùng Gemini API gói miễn phí, hoặc dùng Ollama trên máy chủ của công ty để dữ liệu không ra ngoài.

## Cách hoạt động

```mermaid
flowchart LR
  subgraph Nạp tài liệu
    A[Tệp tải lên] --> B[Tách theo Điều, mục]
    B --> C[(PostgreSQL + pgvector)]
    B --> D[Trích thực thể, quan hệ] --> E[(Neo4j)]
    E --> F[Cộng đồng Leiden và báo cáo]
  end
  subgraph Trả lời
    Q[Câu hỏi] --> R{Hỏi về cả kho?}
    R -- không --> S[Tìm bằng vector và BM25,<br/>hoặc đọc trọn tài liệu được nêu tên] --> T[LLM chấm lại từng đoạn]
    R -- có --> U[Đọc báo cáo cộng đồng]
    T --> V[Câu trả lời kèm nguồn<br/>và cảnh báo mâu thuẫn]
    U --> V
  end
  C --> S
  F --> U
```

Next.js 15, React 19, Tailwind 4 · Drizzle, PostgreSQL 16+ với pgvector · Neo4j · BullMQ, Redis · LangGraph · Gemini hoặc Ollama · Auth.js

## Chạy thử

Cần Node.js 20 trở lên, Docker, một cơ sở dữ liệu Neo4j ([Aura Free](https://neo4j.com/product/auradb/) là đủ) và một [khoá Gemini API miễn phí](https://aistudio.google.com/apikey).

```bash
npm install
cp .env.example .env     # rồi điền GEMINI_API_KEY, AUTH_SECRET và các biến NEO4J_
docker compose up -d     # PostgreSQL và Redis
npm run db:setup         # tạo bảng, chỉ mục và tài khoản mẫu
npm run dev              # http://localhost:3000
```

Mở cửa sổ thứ hai cho tiến trình xử lý tài liệu:

```bash
npm run worker
```

Tài khoản mẫu, đăng nhập bằng Google và nhập từ Google Drive: xem [README-VI.md](README-VI.md).

## Chất lượng đo được

Đo ngày 28/12/2026 trên 56 tài liệu (563 đoạn) với 114 câu hỏi có đáp án. Một đoạn chỉ được tính là đúng khi đúng tài liệu, đúng điều khoản và có giá trị của đáp án.

| Đoạn đúng đứng đầu kết quả tìm | Trước khi sửa | Hiện tại |
| --- | --- | --- |
| Không nhờ LLM chấm lại | 11,4% | 97,4% |
| Có LLM chấm lại | 76,3% | 100% |

Câu hỏi và tài liệu do cùng một bộ sinh tạo ra nên dùng từ ngữ gần nhau; câu hỏi thật của nhân viên sẽ khó hơn. Bảng đầy đủ, cách đo và hạn mức gói miễn phí nằm trong [docs/KIEM-THU-HIEU-NANG.md](docs/KIEM-THU-HIEU-NANG.md).

## Lệnh thường dùng

Các lệnh đọc `.env` và làm việc trên đúng cơ sở dữ liệu ghi trong đó.

| Lệnh | Việc |
| --- | --- |
| `npm run eval:rag -- eval/questions-bench.json --no-rerank` | Đo lại phần tìm kiếm bằng 114 câu hỏi |
| `npm run test:permissions` | Kiểm tra không tài khoản nào đọc được tài liệu ngoài quyền |
| `npm run test:leiden` | Kiểm tra thuật toán Leiden, không cần cơ sở dữ liệu |
| `npm run test:graph` | Kiểm tra ghi, xoá đồ thị; chạy trên hai cơ sở dữ liệu riêng trong `docker-compose.test.yml` |
| `npm run graph:build` | Dựng lại cộng đồng chủ đề và báo cáo |
| `npm run rag:reembed -- --apply` | Tạo lại vector sau khi đổi mô hình |
| `npm run graph:keep` | Giữ Neo4j Aura Free không tự tạm dừng ([đặt lịch](README-VI.md#neo4j-aura-free-tự-tạm-dừng)) |

## Tài liệu

- [README-VI.md](README-VI.md): cài đặt từng bước, phân quyền, xử lý sự cố
- [docs/TRIEN-KHAI-NOI-BO.md](docs/TRIEN-KHAI-NOI-BO.md): chạy toàn bộ trên máy chủ của công ty
- [docs/KIEM-THU-HIEU-NANG.md](docs/KIEM-THU-HIEU-NANG.md): các phép đo
- [docs/RAG-ROADMAP.md](docs/RAG-ROADMAP.md): các cải tiến đã làm và biến môi trường
