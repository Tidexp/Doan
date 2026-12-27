# Báo cáo rà soát đồ án Knowledge OS

**Ngày:** 28/12/2026 · **Phiên bản:** nhánh `graphrag-quality-benchmark`, commit `c0cae1b`
**Phạm vi:** GraphRAG (trọng tâm), chức năng, bảo mật, giao diện, hạ tầng, báo cáo đồ án. Mọi đề xuất đều làm được với chi phí 0 đồng.

**Cập nhật cùng ngày:** nhóm lỗi B (đồ thị mất dữ liệu, đăng nhập, trò chuyện, tải lên) đã được sửa trong mã nguồn, ở commit ngay sau `c0cae1b`. Mục nào đã sửa đều ghi rõ kết quả trước và sau. Số dòng trong báo cáo tính theo commit `c0cae1b`, tức trước khi sửa.

Mỗi phát hiện ghi rõ mức bằng chứng:

- **[Chạy]**: đã tái hiện hoặc đo trên hệ thống chạy thật.
- **[Mã]**: kết luận từ việc đọc mã, chưa chạy thử.

Các phép thử có ghi dữ liệu chạy trên một bản Docker tách riêng, đã gỡ sau khi xong. CSDL thật chỉ được đọc.

---

## 1. Kết luận chính

Phần lõi của đồ án hoạt động tốt và có số đo: cộng đồng Leiden phân cấp, truy hồi toàn cục, phát hiện mâu thuẫn, phân quyền đọc tài liệu. Điểm yếu tập trung ở ba chỗ:

- đồ thị có thể mất dữ liệu mà không báo (đã sửa);
- đồ thị đang làm phần tìm đoạn văn kém đi, không phải tốt lên;
- báo cáo đồ án chưa nói thẳng điều thứ hai, dù số liệu trong Bảng 4.4 đã cho thấy.

| # | Vấn đề | Hậu quả | Mục | Trạng thái |
|---|---|---|---|---|
| 1 | Neo4j Aura không còn truy cập được | Có thể mất toàn bộ đồ thị thật, hạn ước tính quanh **01/01/2027** | 2.1 | **Chờ bạn** |
| 2 | Xoá hoặc xử lý lại tài liệu khi đã có cộng đồng | Tài liệu mất hết thực thể, bỏ qua kiểm tra mâu thuẫn, giao diện vẫn báo hoàn tất | 3.2 | Đã sửa |
| 3 | Dựng lại cộng đồng lúc LLM lỗi | Báo cáo cũ bị xoá: 15 còn 6 | 3.2 | Đã sửa |
| 4 | Từ khoá và đồ thị đẩy đoạn đúng xuống dưới | hit@1 từ 72,7% còn 22,7% khi không có rerank | 3.3 | Chưa |
| 5 | Embedding không biết đoạn thuộc tài liệu nào | Thêm tiêu đề nâng hit@1 từ 36,7% lên **96,7%** | 3.3 | Chưa |
| 6 | Góc nhìn "Thực thể" hỏng trên bản tự triển khai | Lỗi 503 với mọi tài khoản | 3.2 | Đã sửa |
| 7 | Khoá một tài khoản đang đăng nhập | Trình duyệt chuyển hướng vô hạn | 4.1 | Đã sửa |
| 8 | Một số câu trong báo cáo đồ án không khớp thực tế | Dễ bị hỏi vặn khi bảo vệ | 7.1 | Chưa |

**Nếu chỉ kịp làm hai việc nữa:** cứu Aura, và thêm tiêu đề tài liệu vào embedding.

> *hit@k*: tỉ lệ câu hỏi có đoạn đúng nằm trong k kết quả đầu. *MRR*: trung bình nghịch đảo thứ hạng của đoạn đúng đầu tiên, càng gần 1 càng tốt.

---

## 2. Làm ngay, trước mọi việc khác

### 2.1. Cứu Neo4j Aura

Tên miền của instance trong `.env` không còn phân giải được **[Chạy]**. Điều này khớp với trạng thái đang tạm dừng hoặc đã bị xoá. Tôi không vào được trang quản trị nên chưa biết là trường hợp nào.

Theo Neo4j, bản Free tự tạm dừng sau 72 giờ không có lệnh ghi ([hỗ trợ](https://support.neo4j.com/s/article/4406830696083-Why-is-my-AuraDB-Free-Instance-Paused)) và bị xoá sau 30 ngày tạm dừng ([tài liệu](https://neo4j.com/docs/aura/managing-instances/instance-actions/)). Lần ghi đồ thị cuối là khoảng 29/11/2026, nên hạn xoá ước tính quanh 01/01/2027.

1. Vào console.neo4j.io và bấm **Resume**.
2. Tải ngay một bản sao lưu.
3. Giữ thêm một bản Neo4j chạy bằng Docker trên máy để dự phòng cho ngày bảo vệ.
4. Đặt lịch chạy một lệnh ghi nhỏ mỗi 2 ngày (Windows Task Scheduler là đủ) để instance không tạm dừng lần nữa.

Nếu instance đã mất, hãy tạo instance mới, cập nhật `.env`, rồi dựng lại đồ thị từ 563 đoạn trong Postgres bằng `npm run graph:build -- --reextract`. Cách này tốn nhiều lượt gọi LLM và kết quả sẽ không giống hệt bản cũ.

### 2.2. Chạy lại ứng dụng để nạp bản sửa

Lỗi mất đồ thị (mục 3.2) đã được sửa trong mã nguồn, nhưng worker đang chạy (từ 23:30 ngày 27/12) vẫn giữ mã cũ trong bộ nhớ. Hãy dừng worker rồi chạy lại `npm run worker`. Web chạy bằng `npm run dev` thì tự nạp mã mới. Trước lúc đó, đừng xoá tài liệu hay bấm "Xử lý lại": CSDL thật có 46 cộng đồng, đúng điều kiện gây lỗi.

Lần dựng cộng đồng đầu tiên sau khi cập nhật sẽ viết lại toàn bộ báo cáo, khoảng 46 lượt gọi LLM, vì cách nhận biết báo cáo cũ đã thay đổi. Nếu hết hạn mức giữa chừng, bản đang dùng vẫn giữ nguyên và lần sau viết tiếp phần còn thiếu.

Nhật ký thật có 57 lần ghi đồ thị, chưa lần nào hỏng, nên dữ liệu hiện tại chưa bị ảnh hưởng.

---

## 3. GraphRAG

### 3.1. Đánh giá từng phần

| Thành phần | Đánh giá | Cơ sở |
|---|---|---|
| Leiden phân cấp tự viết | Tốt | Đạt modularity 0,4198 trên đồ thị karate club, bằng giá trị tốt nhất đã biết **[Chạy]** |
| Truy hồi toàn cục | Tốt, mẫu còn nhỏ | Thắng RAG thường 8–1 về đầy đủ, 8–1 về đa dạng, 9–1 về giúp người đọc tự đánh giá. Tính trực tiếp chưa khác biệt rõ (4–2) |
| Phát hiện mâu thuẫn | Tốt | Tìm đủ 2/2 mâu thuẫn trong bộ thử nhỏ của tôi, không báo nhầm khác biệt giữa các chi nhánh **[Chạy]**. Báo cáo đồ án đo trên bộ lớn hơn: độ chính xác 90–100%, độ bao phủ 70–80% |
| Duyệt đồ thị để tìm đoạn | Yếu | Giảm độ chính xác ở mọi phép đo (3.3) **[Chạy]** |
| Gộp thực thể | Yếu | Ít nhất 7/17 lần gộp sai quy tắc (3.5) **[Chạy]** |
| Bằng chứng trong báo cáo cộng đồng | Yếu | 51% phát hiện có số liệu nêu con số không có trong đoạn được trích (3.6) **[Chạy]** |
| Chịu lỗi khi Neo4j hoặc LLM hỏng | Tốt sau khi sửa | Trước đây mất dữ liệu hoặc chờ hơn một phút. Nay giữ dữ liệu cũ và báo trên giao diện (3.2) **[Chạy]** |

### 3.2. Lỗi làm mất hoặc sai dữ liệu đồ thị (đã sửa)

**Lỗi nặng nhất: tài liệu mất đồ thị mà không ai biết [Chạy].**
`src/lib/graph/queries.ts:319` dùng `DELETE c` để dọn khái niệm không còn thực thể. Nếu khái niệm đó đã thuộc một cộng đồng, Neo4j từ chối xoá vì còn quan hệ, và cả bước đồ thị bị huỷ. Tôi đã tái hiện trên ứng dụng: xoá một tài liệu rồi tải lên tài liệu mới. Tài liệu mới báo hoàn tất, không có cảnh báo nào, nhưng có 0 thực thể và không được kiểm tra mâu thuẫn.

Sau khi sửa:

- Đồ thị của một tài liệu được thay trong một transaction. Ghi lỗi thì bản cũ còn nguyên.
- Danh sách và trang chi tiết hiện nhãn "Đồ thị lỗi" hoặc "Đồ thị thiếu", kèm nút "Xử lý lại".
- Đoạn không đổi nội dung giữ nguyên mã khi xử lý lại, nên trích dẫn trong câu trả lời cũ và báo cáo cộng đồng vẫn trỏ đúng chỗ.

**Các lỗi khác, trước và sau khi sửa** (đều **[Chạy]**, trừ dòng ghi khác):

| Lỗi | Trước | Sau |
|---|---|---|
| Dựng lại cộng đồng lúc LLM lỗi thì xoá báo cáo cũ | Dùng khoá API sai: 15 báo cáo còn 6 | Báo cáo và cộng đồng không đổi. Quá 20% báo cáo lỗi thì không thay bản cũ; phần đã viết được giữ làm nháp cho lần sau |
| Góc nhìn "Thực thể" hỏng trên Neo4j 5.26 Community | Lỗi 503 với mọi vai trò | Mở được với cả bốn vai trò đã thử. Chưa thử được trên Aura |
| Neo4j ngừng hoặc treo thì câu hỏi quan hệ phải chờ | Ngừng: 67,7 giây. Treo: quá 100 giây vẫn chưa xong | Câu đầu khoảng 8 giây. Trong 5 phút tiếp theo, các câu sau bỏ qua đồ thị nên không phải chờ |
| Xoá tài liệu lúc Neo4j ngừng thì thực thể còn nguyên | Còn 17/17, lần dựng sau vẫn dùng | Lần dựng sau dọn hết phần còn sót |
| Ghi đồ thị đồng thời gây deadlock | 12/24 lần ghi hỏng | 24/24 thành công, nhờ một khoá ghi chung |
| Gộp thực thể chồng lấn làm mất liên kết | Mất liên kết | Tính nhóm bằng union-find trước rồi mới ghi |
| Sửa đoạn để lại khái niệm mồ côi, không kiểm tra lại mâu thuẫn | 4 khái niệm mồ côi | Dọn mồ côi và kiểm tra lại mâu thuẫn của đoạn vừa sửa |
| Báo cáo cộng đồng không biết mình đã cũ | Chỉ so tên thực thể **[Mã]** | So cả nội dung các đoạn nguồn |
| Kiểm tra mâu thuẫn cắt ở 120 cặp, không theo thứ tự nào | Có thể bỏ sót ngẫu nhiên **[Mã]** | Xét lần lượt mỗi chủ đề một cặp, có ghi log khi phải cắt |
| `npm run graph:build` không ghi nhật ký dựng | Không thêm dòng nào | Ghi cả lần thành công, lần lỗi và lần bị dừng giữa chừng |

**Phát hiện thêm trong lúc sửa, cũng đã sửa [Chạy]:**

- Xoá một tài liệu đúng lúc tài liệu khác nhắc tới cùng khái niệm làm lần ghi của tài liệu kia hỏng. Khoá ghi chung xử lý luôn trường hợp này.
- Hai phiên bản của một văn bản được xử lý cùng lúc thì mỗi bên ghi một dòng cho cùng một mâu thuẫn.
- Dựng cộng đồng khi đồ thị trống, hoặc khi `NEO4J_URI` trỏ sang hệ thống khác, sẽ thay báo cáo tốt bằng bản thiếu. Nay lệnh dừng lại và chỉ cách xử lý (`--reextract` hoặc `--prune`).

**Kiểm thử tự động.** `npm run test:graph` có 19 bài, chạy khoảng 20 giây trên CSDL dùng một lần, không tốn lượt LLM và không đọc `.env`. Để chắc các bài thử bắt được lỗi, tôi gỡ thử 6 bản sửa, mỗi lần một bản: lần nào cũng có bài thử báo hỏng.

```powershell
docker compose -f docker-compose.test.yml up -d --wait
npm run test:graph
docker compose -f docker-compose.test.yml down -v
```

### 3.3. Chất lượng truy hồi: đồ thị và từ khoá đang làm hại

Tôi chạy cùng 22 câu hỏi qua từng cấu hình, trên bản thử gồm 11 tài liệu, embedding Gemini và đồ thị do chính hệ thống trích xuất **[Chạy]**:

| Cấu hình | hit@1 | hit@3 | hit@6 | MRR |
|---|---|---|---|---|
| Chỉ vector | **72,7** | **90,9** | **100** | **0,822** |
| Vector + từ khoá | 27,3 | 86,4 | 90,9 | 0,538 |
| Vector + từ khoá + đồ thị | 22,7 | 50,0 | 90,9 | 0,427 |
| Ép dùng đồ thị | 18,2 | 27,3 | 59,1 | 0,292 |
| Tự động, không rerank | 9,1 | 68,2 | 90,9 | 0,393 |
| Tự động, có rerank | 81,8 | 90,9 | 95,5 | 0,864 |

Bước rerank bằng LLM đang che lỗi của các bước trước. Khi nó hỏng (4/22 câu trong lần đo này), người dùng nhận thứ hạng kém. Số liệu sẵn có của đồ án cho cùng kết luận:

- Bảng 4.4, 15 câu: ép đồ thị đạt MRR 0,694, thấp hơn chỉ vector 0,750.
- Lần đo 114 câu ngày 01/12: hit@6 từ 86,8 (chỉ vector) còn 70,2 (tự động). Chế độ tự động làm mất 23 câu và chỉ cứu được 4 câu.

Hệ quả nhìn thấy được **[Chạy]**: với câu "Lập bảng so sánh mức phụ cấp lưu trú công tác phí của ba chi nhánh", hệ thống trả lời Hà Nội "Chưa có thông tin", trong khi tài liệu ghi 320.000 đồng. Tìm kiếm ban đầu có đủ ba đoạn đúng ở hạng 1–3. Điểm cộng của đồ thị đẩy chúng xuống, và rerank hết giờ nên không cứu được.

#### Nguyên nhân 1: embedding không chứa tên tài liệu

361/423 đoạn từ DOCX và PDF (85%) không nhắc đến chi nhánh, công ty hay năm của chính tài liệu đó. Các quy chế của ba chi nhánh vì thế có embedding gần như giống nhau. Chỉ cần ghép tiêu đề vào trước nội dung khi tạo embedding **[Chạy]**:

| Văn bản đem đi embedding | Mô hình, số câu | hit@1 | hit@3 | hit@6 | MRR |
|---|---|---|---|---|---|
| Chỉ nội dung (hiện tại) | Gemini, 30 câu | 36,7 | 86,7 | 96,7 | 0,618 |
| **Tiêu đề + nội dung** | Gemini, 30 câu | **96,7** | **100** | **100** | **0,983** |
| Chỉ nội dung (hiện tại) | bge-m3, 114 câu | 45,6 | 62,3 | 85,1 | 0,577 |
| **Tiêu đề + nội dung** | bge-m3, 114 câu | **91,2** | **96,5** | **98,2** | **0,944** |

Anthropic báo cáo hiệu ứng cùng hướng khi thêm ngữ cảnh vào từng đoạn trước khi embedding ([Contextual Retrieval](https://www.anthropic.com/engineering/contextual-retrieval)).

Lưu ý: mọi câu hỏi trong bộ thử đều nêu tên chi nhánh, công ty hoặc năm. Với câu hỏi không nêu, mức tăng sẽ nhỏ hơn.

Cách làm:

1. Sửa ở `pipeline.ts:257` và `reindex-chunk.ts`.
2. Thêm hậu tố `+title` vào giá trị trả về của `currentEmbeddingModel()`, để hệ thống biết vector cũ đã lỗi thời.
3. Viết một script chỉ tạo lại embedding cho 563 đoạn (vừa trong hạn mức 1.000 mỗi ngày). Không dùng "Xử lý lại tất cả", vì nó trích xuất lại cả đồ thị.
4. Lấy tiêu đề từ dòng tiêu đề đầu tiên trong tài liệu. Tệp tải lên qua giao diện hiện có tiêu đề kiểu `quy-che-cong-tac-phi`, không dấu.

#### Nguyên nhân 2: tìm kiếm từ khoá quá thô

Truy vấn hiện tại nối từng âm tiết bằng OR và không xét độ hiếm của từ, nên "quy", "định" nặng ngang "lưu trú". Danh sách từ dừng còn phá từ ghép: "quy trình" chỉ còn "quy", "giải ngân" chỉ còn "ngân" (`query-terms.ts:2-9`).

| Tìm kiếm từ khoá, 114 câu **[Chạy]** | hit@1 | hit@3 | hit@6 | MRR |
|---|---|---|---|---|
| Hiện tại (`ts_rank_cd`) | 6,1 | 12,3 | 21,1 | 0,123 |
| BM25, chỉ nội dung | 50,9 | 72,8 | 93,0 | 0,644 |
| **BM25, tiêu đề + nội dung** | **89,5** | **94,7** | **97,4** | **0,930** |

BM25 chạy trong bộ nhớ, dựng chỉ mục 40 ms, mỗi câu 5 ms, không tốn lượt gọi Gemini. Mã đã đo nằm ở mục 9. Trộn vector có tiêu đề với BM25 đạt 92,1 / 99,1 / 99,1 / 0,953 trên 114 câu (bge-m3).

#### Nguyên nhân 3: cách trộn và lọc

- Truy vấn đồ thị đã xếp hạng theo độ đặc trưng của khái niệm, nhưng `router.ts:110` xếp lại theo số bước nhảy nên mất thứ tự đó. Kết quả vẫn được cộng điểm ngang vector, và gấp đôi trên tuyến đồ thị.
- Truy vấn này chỉ lấy 60 thực thể khớp đầu tiên, trước khi tính độ đặc trưng (`queries.ts:205`). Với từ phổ biến, 60 thực thể đó gần như ngẫu nhiên **[Mã]**.
- Bỏ đoạn gần trùng áp dụng cả giữa các tài liệu (`retrieve.ts:167`), nên bỏ nhầm đoạn của đúng chi nhánh. Chỉ bỏ trùng trong cùng tài liệu nâng hit@6 từ 85,1 lên 92,1 (chỉ vector, bge-m3, 114 câu) **[Chạy]**.
- Rerank chỉ đọc 700 ký tự đầu, coi đoạn thiếu điểm là không liên quan (`rerank.ts:49`) và chỉ thử một lần.

#### Quy trình truy hồi đề xuất

1. Vector và BM25, đều có tiêu đề, trộn bằng RRF.
2. Bỏ trùng trong từng tài liệu.
3. Với câu hỏi so sánh, giữ ít nhất một đoạn cho mỗi tài liệu liên quan.
4. Rerank: đoạn thiếu điểm giữ nguyên thứ hạng cũ; khi lỗi thì thử một mô hình khác.
5. Đồ thị chỉ thêm ngữ cảnh ở cuối, không chiếm chỗ của đoạn vector. Chỉ giữ bước này nếu phép đo cho thấy có lợi.

### 3.4. Dùng đồ thị đúng chỗ

Câu so sánh ba chi nhánh mà hệ thống trả lời sai thì **đồ thị đã có sẵn đáp án đúng**. Một truy vấn trên các nút sự kiện (`HAS_FACT`) trả về ngay **[Chạy]**:

| Chi nhánh | Phụ cấp lưu trú |
|---|---|
| Đà Nẵng | 390.000 đồng/ngày |
| Hà Nội | 320.000 đồng/ngày |
| TP. Hồ Chí Minh | 260.000 đồng/ngày |

Đây là loại câu hỏi đồ thị có lợi thế: so sánh, liệt kê và tổng hợp cùng một thuộc tính trên nhiều tài liệu. Đề xuất: với câu hỏi so sánh, tìm chủ đề khớp trong bảng sự kiện, đưa cả bảng kèm đoạn nguồn vào prompt.

Giới hạn hiện tại: trong ba quy chế này chỉ có 2 chủ đề khớp ở cả ba chi nhánh, 4 chủ đề khớp ở hai, 30 chủ đề nằm ở một. Tôi chưa tách được bao nhiêu trong số 30 là do LLM đặt tên thuộc tính khác nhau. Muốn dùng rộng cần chuẩn hoá tên thuộc tính, và đưa tiêu đề tài liệu vào prompt trích xuất (`extract.ts` hiện không có).

Bốn vai trò nên giữ cho đồ thị: báo cáo cộng đồng cho câu hỏi toàn kho, bảng sự kiện cho câu so sánh, phát hiện mâu thuẫn, và giải thích quan hệ trên giao diện. Nghiên cứu độc lập cũng thấy RAG thường mạnh hơn ở câu hỏi chi tiết, GraphRAG mạnh hơn ở câu hỏi nhiều bước ([so sánh có hệ thống](https://arxiv.org/pdf/2502.11371), [GraphRAG-Bench](https://arxiv.org/pdf/2506.05690v3)).

### 3.5. Gộp thực thể

LLM thực hiện 17 lần gộp, ít nhất 7 lần trái với quy tắc "không gộp các đơn vị khác nhau hay khái niệm cha – con" mà báo cáo đồ án nêu **[Chạy]**. Ví dụ:

- "người lao động chi nhánh hà nội" → "Người lao động"
- "nhân viên mới", "nhân viên chính thức", "nhân viên chuyên môn" → "Nhân viên"
- "nội quy lao động" → "Nội quy lao động 2025"
- "quy chế công tác phí – chi nhánh đà nẵng" → "Quy định công tác phí"

Đề xuất:

- Chặn gộp bằng luật khi hai tên khác nhau ở chi nhánh, năm, số hiệu hoặc tính từ phân loại.
- Loại các khái niệm rỗng nghĩa như "quy định này".
- Lưu nhật ký gộp và cho phép hoàn tác. Hiện việc gộp không đảo ngược được.
- So sánh các tên gần nhau theo embedding. Hiện chỉ so trong từng lô 120 tên theo bảng chữ cái, nên tên đồng nghĩa khác chữ đầu có thể không bao giờ gặp nhau.

### 3.6. Báo cáo cộng đồng

- **Bằng chứng trỏ sai đoạn [Chạy].** Trong 113 phát hiện có số liệu, 58 (51%) nêu con số không có trong đoạn được trích, 10 (9%) nêu con số không có trong bất kỳ tài liệu nào được trích. Ví dụ, phát hiện "phản hồi 10 phút, RTO 3 giờ" trỏ tới đoạn "Đường dây nóng", không có số nào trong hai số đó. Nguyên nhân: mã lấy đoạn đầu tiên nhắc tới thực thể (`graphrag.ts:400`). Danh sách đoạn còn bị lọc ô trống nên có thể lệch với danh sách tài liệu (`graphrag.ts:413`) **[Mã]**; phần lệch này đã sửa.
- **Thiếu đầu vào [Mã].** Prompt chỉ nhận 4 đoạn, mỗi đoạn 900 ký tự, không nhận các sự kiện đã trích xuất. Nên đưa sự kiện kèm mã đoạn vào, bắt LLM trả về mã đoạn cho từng phát hiện, rồi loại phát hiện có số không khớp.
- **Lộ tiêu đề [Chạy], đã sửa.** Góc nhìn "Thực thể" và prompt toàn cục từng chứa nguyên tiêu đề do LLM viết từ tài liệu phòng khác. Nay ai chỉ đọc được một phần cộng đồng sẽ thấy tên lấy từ phần họ được đọc.
- **Dựng chậm [Chạy].** 15 cộng đồng mất 141 giây vì viết tuần tự. Viết 3–4 báo cáo song song trong giới hạn lượt gọi mỗi phút.
- **Xếp hạng nghèo [Chạy].** 40/46 báo cáo có cùng điểm quan trọng 9, nên điểm này không phân biệt được gì. Nên tạo embedding cho báo cáo và xếp theo độ gần với câu hỏi.
- **Dữ liệu lẫn [Chạy].** Khoảng 7/16 cộng đồng cấp thấp nhất nói về chính đồ án, do 4 tài liệu của dự án nằm trong kho. Nên bỏ chúng khỏi bộ trình diễn.

### 3.7. Định tuyến

Bộ luật nhận đúng 7/10 câu toàn kho trong bộ đánh giá, nhưng chỉ 1/7 câu cùng ý khi đổi cách diễn đạt **[Chạy]**. Ví dụ "Tài liệu nội bộ nói về những gì?" bị đưa sang vector.

- Khi luật không chắc, hỏi một mô hình nhỏ hoặc so embedding với các câu mẫu.
- Đo độ chính xác định tuyến và đưa vào báo cáo.
- Tuyến toàn cục hiện bỏ qua bước cảnh báo mâu thuẫn **[Mã]**. Nên bổ sung.
- Lưu các cộng đồng đã dùng vào vết truy hồi, để giao diện giải thích được câu trả lời GraphRAG **[Mã]**.

### 3.8. Đánh giá thực nghiệm: phần cần bổ sung nhất

| Thiếu | Nên làm |
|---|---|
| Chưa có số liệu nào cho thấy đồ thị giúp tìm đoạn | Thêm 30–50 câu so sánh và nhiều bước, là loại câu đồ thị có lợi thế |
| 114 câu đều nêu tên chi nhánh, công ty hoặc năm | Thêm câu không nêu, để đo công bằng hơn |
| RAG thường chỉ nhận 6 đoạn, GraphRAG nhận tới 20 | Chạy thêm RAG thường với 20 đoạn |
| Không đo câu trả lời có đúng không | 114 câu đã có `expectedText`: kiểm tra câu trả lời có chứa đáp án, không cần LLM giám khảo |
| Chỉ 10 câu toàn cục | Tăng lên 30. Với 10 câu, ba tiêu chí đầu vừa đủ ý nghĩa thống kê (kiểm định dấu p ≈ 0,04; 0,04; 0,02), tính trực tiếp thì không (p ≈ 0,69) |
| Chưa có bảng cắt bỏ thành phần | Chỉ vector → thêm tiêu đề → thêm BM25 → thêm đồ thị → thêm rerank |
| Đề cương hứa đo thời gian xử lý theo quy mô, hiện chỉ có 15 và 17 tài liệu | Đo 5, 15, 30, 56 tài liệu |

---

## 4. Chức năng, backend, bảo mật

### 4.1. Lỗi chức năng và bảo mật

**Đã sửa [Chạy]:**

| Lỗi | Trước | Sau |
|---|---|---|
| Khoá tài khoản đang đăng nhập | Trình duyệt chuyển hướng vô hạn | Về trang đăng nhập rồi dừng |
| Đăng nhập sau HTTPS (tunnel, proxy) | Không vào được | Vào được qua cả HTTP và HTTPS |
| Mô hình viết trích dẫn sai kiểu (`[^1]`, `[1]`, `【1】`) | Mất hết nguồn, gặp ở 1/10 câu | Đổi về `[#n]` trước khi lưu; số không có thật thì giữ nguyên |
| Tải tài liệu vào phòng ban khác | Nhân viên làm được | Bị chặn (403), ô chọn chỉ hiện phòng của mình. Admin vẫn chọn được mọi phòng |
| Mã phòng ban sai | Lỗi 500, để lại tệp rác | Lỗi 400, không ghi tệp |
| Thứ tự đoạn trên trang chi tiết | Sai ở 41/54 tài liệu thật | Đúng ở cả 17 tài liệu thử |
| Xoá hàng loạt khi máy chủ từ chối | Vẫn báo thành công | Báo đúng, ví dụ "Đã xóa 1/2 tài liệu. 1 thất bại." |
| Bước trả lời hỏng | Mất câu hỏi | Câu hỏi còn nguyên, có nút "Thử lại"; phần đang viết dở được lưu kèm ghi chú |
| Gửi JSON hỏng | Lỗi 500 | Lỗi 400 ở cả 6 API đã thử |

**Chưa sửa:**

| Mức | Lỗi | Bằng chứng | Cách sửa |
|---|---|---|---|
| Vừa | 8 cảnh báo bảo mật trong thư viện: 3 nghiêm trọng, 3 cao, 2 vừa | **[Chạy]** `npm audit` | `npm audit fix`, nâng `next` lên 15.5.31. Chưa kiểm chứng khả năng khai thác |
| Vừa | Không giới hạn số câu hỏi mỗi người, một tài khoản dùng hết được hạn mức cả hệ thống | **[Mã]** | Đếm theo người dùng bằng Redis sẵn có |
| Thấp | CSV ngăn bằng dấu chấm phẩy bị từ chối, thông báo không nói rõ lý do | **[Chạy]** | Nhận cả `;`, hoặc nêu rõ trong thông báo |
| Thấp | Tải lên tệp trùng làm lộ rằng phòng khác đã có tệp đó | **[Chạy]** | Trả thông báo chung |
| Thấp | Nội dung tài liệu chứa `</document>` có thể phá khung prompt (`generate.ts:141`) | **[Mã]** | Thay dấu `<` trong nội dung trước khi ghép |
| Thấp | Khi kho lớn, người ít quyền có thể nhận thiếu kết quả, vì quyền được lọc sau khi quét chỉ mục HNSW | **[Mã]** | Bật `hnsw.iterative_scan` (cần pgvector 0.8 trở lên) |
| Thấp | Bộ đếm chống dò mật khẩu nằm trong bộ nhớ, mất khi khởi động lại | **[Mã]** | Chuyển sang Redis |

### 4.2. Chức năng còn thiếu

- Không sửa được quyền, phòng ban hay tên tài liệu sau khi tải lên. Muốn đổi phải xoá và tải lại.
- Không xem hoặc tải được tệp gốc.
- Người dùng không tự đổi được mật khẩu.
- Quản lý không sửa hay xử lý lại được tài liệu của phòng mình nếu người khác tải lên. Mã ghi rõ đây là chủ ý, nhưng cả 56 tài liệu hiện có đều do Admin tải nên chỉ Admin sửa được.
- Cột `sources.version` có nhưng không dùng: hệ thống không biết văn bản 2025 thay thế văn bản 2024. Thêm "ngày hiệu lực" và "thay thế cho" sẽ giúp phân biệt mâu thuẫn thật với phiên bản cũ.

### 4.3. Đã kiểm tra và đạt

- Đọc chéo phòng ban bị chặn ở mọi API đã thử. `test:permissions` chạy lại sau khi sửa: 415 phép kiểm tra, 0 lỗi.
- Hội thoại: người khác không đọc, đổi tên, xoá hay đánh giá được.
- Chất lượng dữ liệu: báo sai, rút báo cáo, xử lý, mở lại đều đúng quyền.
- Nhập người dùng từ CSV: phát hiện đúng email sai, email lặp, phòng ban lạ.
- Sửa đoạn: cập nhật chỉ mục trong 2 giây.
- Câu hỏi nối tiếp được viết lại đúng, câu ngoài phạm vi bị từ chối, một phép thử chèn lệnh vào tài liệu không thành công.
- Kiểm tra kiểu, ESLint, `test:leiden`, `test:graph` và bản build đều đạt sau khi sửa. Lịch sử git không có khoá bí mật.

---

## 5. Giao diện

| Vấn đề | Chi tiết |
|---|---|
| Bấm nguồn D2 lại mở D1 | `graph-client.tsx:127` luôn chọn nguồn đầu tiên |
| Bảng Markdown hiện thô | Câu trả lời dạng bảng hiện nguyên các dấu gạch đứng và gạch ngang. Đây là dạng câu trình diễn tốt nhất cho GraphRAG nên cần sửa sớm |
| Thông báo chờ không đúng | "Đang tìm kiếm trong tài liệu…" giữ nguyên hơn 19 giây dù đã sang bước viết câu trả lời |
| Nhãn "GRAPH" khó hiểu | Không có giải thích, mất sau khi tải lại trang |
| Tương phản thấp | Chế độ "Đêm": nút chính 2,7:1, nút "Mở" 1,65:1. Chế độ "Giấy": chữ cam nhỏ 3,4–4,0:1. Chuẩn WCAG AA cần 4,5:1 |
| Bộ chọn chế độ màu | "Mực" dùng biểu tượng màn hình, dễ hiểu nhầm là "theo hệ thống". Chưa có lựa chọn theo hệ thống |
| Trang tổng quan sai giờ khi chạy Docker | Hiện "Chào buổi chiều" lúc 00:05. Đặt `TZ=Asia/Ho_Chi_Minh` (đã thử) hoặc định dạng giờ ở trình duyệt |
| Nút tài liệu trên đồ thị trông giống nhau | Tên bị cắt còn "quy-che-…". Nên hiện phần khác biệt như chi nhánh, năm |
| Đồ thị thiếu tìm kiếm | Chưa tìm được thực thể, chưa xem được đường nối giữa hai thực thể, chưa mở được đồ thị từ câu trả lời |
| Điện thoại | Không có lối vào lịch sử trò chuyện; vùng đồ thị chặn thao tác cuộn trang |
| Màn hình rộng 1024 px | Thanh trên tràn 34 px, nút đăng xuất bị cắt một phần **[Chạy]** |
| Thông báo lỗi | Đồ thị lỗi hiện nguyên văn tiếng Anh; nhật ký hiện tên bước nội bộ như `detect_conflicts` |
| Trang quản trị | Gạch chân tab đè lên chữ "WORKSPACE SETTINGS", có thanh cuộn thừa, còn nhãn tiếng Anh |

Điểm tốt: không tràn ngang ở 375 px, thanh điều hướng dưới trên điện thoại rõ ràng, luồng trích dẫn dễ dùng.

---

## 6. Hạ tầng với chi phí 0 đồng

### 6.1. Hạn mức miễn phí

| Dịch vụ | Hạn mức | Đo được | Cần làm |
|---|---|---|---|
| Upstash Redis | 500.000 lệnh/tháng ([cách tính](https://upstash.com/docs/redis/overall/billing)) | Worker rảnh gửi 105 lệnh/phút, khoảng 4,5 triệu/tháng. Chạy liên tục thì hết sau khoảng 3,3 ngày | **Đã sửa:** còn khoảng 0,35 triệu/tháng, việc mới vẫn nhận ngay. Đổi lại, nếu worker sập giữa chừng, việc dở được nhận lại sau khoảng 5 phút |
| Neon Postgres | 100 giờ CU/tháng ([gói](https://neon.com/docs/introduction/plans)), tự ngủ sau 5 phút | Trang Tài liệu hỏi lại mỗi 4 giây nên CSDL không ngủ khi trang mở **[Mã]** | **Đã sửa:** chỉ hỏi lại khi có tài liệu đang xử lý và tab đang hiển thị |
| Neo4j Aura | Tạm dừng sau 72 giờ không ghi | Không truy cập được | Mục 2.1 |
| Gemini | Khoảng 1.000 embedding/ngày | Mô hình trả lời chính báo 503 nhiều lần trong tối 27/12. Rạng sáng 28/12, bước trích đồ thị của một tài liệu 8 đoạn mất 2 phút 45 giây, tài liệu tương tự chỉ 4,7 giây | Gọi song song mô hình dự phòng nếu 3 giây chưa có chữ nào. Đặt giới hạn khoảng 90 giây cho mỗi lượt trích xuất (`extract.ts:176`, `extract.ts:195`) để chuyển sang mô hình khác |

### 6.2. Cấu hình và triển khai

- **Tệp mẫu dùng mô hình đã ngừng phục vụ.** `.env.example`, `.env.selfhost.example`, `docker-compose.selfhost.yml` và `src/lib/env.ts:24-27` mặc định `gemini-2.0-flash`, ngừng từ 01/06/2026 ([Google](https://ai.google.dev/gemini-api/docs/changelog)). Ai cài theo hướng dẫn sẽ không chạy được. Hãy chép tên mô hình từ `.env` đang dùng.
- **SDK Gemini cũ.** `@google/generative-ai` không còn được bảo trì, Google khuyên dùng `@google/genai` ([tài liệu](https://ai.google.dev/gemini-api/docs/libraries)). Không gấp trước ngày bảo vệ.
- **Docker.** Ảnh nặng 2,28 GB và chạy bằng root. Dùng build nhiều tầng với `output: "standalone"`, thêm người dùng thường. `docker-compose.yml` cho phát triển thiếu Neo4j. Khi build, Next.js tải phông chữ từ Google, nên hãy build ảnh trước ngày bảo vệ, đừng để tới lúc không có mạng.
- **Sao lưu.** Tài liệu triển khai chưa nhắc sao lưu Neo4j.
- **README.** `README.md` vẫn là bản mẫu của Next.js. `README-VI.md` trỏ tới tệp không tồn tại (`SETUP.md`, `START.md`) và nêu quyền xem theo phòng ban cấp dưới, là tính năng chưa có.
- **Ứng dụng Android** (`D:\AndroidProjekts\DoanRAG`) **chưa có git, chỉ có một bản trên máy.** Tạo kho và đẩy lên ngay. Ngoài ra: phiên đăng nhập lưu không mã hoá, cho phép HTTP với mọi máy chủ. Tôi chỉ đọc mã, chưa build.
- **CI.** GitHub Actions chạy miễn phí kiểm tra kiểu, ESLint, `test:leiden` và build cho mỗi lần đẩy mã.
- **Tệp thông tin đăng nhập Neo4j** nằm ngay thư mục gốc ổ D. Nên chuyển vào trình quản lý mật khẩu.
- **Mã chưa gộp.** 4 commit chưa vào `main`. 5 mục chưa được git theo dõi, gồm cả đề cương.

---

## 7. Báo cáo đồ án và chuẩn bị bảo vệ

### 7.1. Những câu cần sửa

| Trong báo cáo | Kết quả rà soát | Cách xử lý |
|---|---|---|
| "câu trả lời luôn kèm trích dẫn" (Tóm tắt) | 1/10 câu mất trích dẫn | Sửa lỗi 4.1, hoặc bỏ chữ "luôn" |
| "Neo4j mất kết nối thì tài liệu vẫn tìm được" (2.3) | Đúng, nhưng chờ 67,7 giây | Sửa driver, đo lại, ghi số mới |
| "gom … một cách thận trọng" (3.3) | Ít nhất 7/17 lần gộp sai | Thêm luật chặn, hoặc đưa vào hạn chế |
| "158 phép kiểm tra, 0 rò rỉ" (4.6) | Đúng với đoạn văn, chưa kiểm tra tiêu đề cộng đồng | Sửa lỗi 3.6, thêm vào kịch bản kiểm thử |
| "4 góc nhìn" (4.6) | Một góc nhìn hỏng trên bản nội bộ | Sửa lỗi 3.2 |
| Bảng 4.4 không có bàn luận | Đồ thị và lai đều kém chỉ vector | Viết một đoạn giải thích (7.2, câu 1) |
| hit@6 giảm "khi bước rerank gặp lỗi" (Hạn chế) | Chỉ là một phần. Nguyên nhân chính là thiếu tiêu đề và cách trộn | Viết lại theo mục 3.3 |
| Câu hỏi sự kiện bản cloud "khoảng 1 giây" (Bảng 4.10) | Tối 27/12 đo được 4–28 giây | Ghi p50, p95 và thời điểm đo |
| "16 GB RAM, không GPU" (Bảng 4.10) | Máy này có 31,3 GB RAM và RTX 4050 | Nếu 16 GB là giới hạn của Docker thì ghi rõ |

### 7.2. Câu hỏi hội đồng có thể đặt ra

1. **Đồ thị giúp gì so với vector?** Với câu tra cứu một ý thì không giúp, và đồ án đã đo được điều đó. Đồ thị có giá trị ở câu hỏi toàn kho (thắng 8–1), phát hiện mâu thuẫn, và so sánh nhiều văn bản. Kết luận này khớp với các nghiên cứu ở mục 3.4.
2. **10 câu hỏi có đủ tin cậy không?** Đủ ý nghĩa thống kê cho ba tiêu chí, chưa đủ cho tính trực tiếp. Tốt nhất là tăng lên 30 câu trước ngày bảo vệ.
3. **Báo cáo cộng đồng do LLM viết, làm sao biết không bịa?** Hiện là điểm yếu (3.6). Sau khi thêm bước đối chiếu số liệu, đây sẽ là điểm cộng.
4. **Văn bản mới thay văn bản cũ thì sao?** Hệ thống nêu cả hai giá trị, chưa biết văn bản nào còn hiệu lực (4.2).

### 7.3. Hình thức

- Mục tài liệu tham khảo còn câu "cần kiểm tra lại thông tin xuất bản trước khi nộp". Tôi đã đối chiếu, chép bản dưới đây rồi xoá câu đó.
- 5/8 công trình chưa được trích dẫn trong thân bài: Lewis, Blondel, Newman, Cormack, Malkov.
- Chỉ có 2 hình trong 21 trang. Nên thêm sơ đồ ca sử dụng, sơ đồ thực thể – liên kết, sơ đồ tuần tự và ảnh màn hình.
- Chưa có lời cam đoan, danh mục hình, bảng và từ viết tắt. Đối chiếu với mẫu của trường.
- Bản trong `Downloads\Doan` cũ hơn bản trong `docs\` (thiếu Bảng 4.5 và 4.7). Nộp bản trong `docs\`.

Tài liệu tham khảo đã đối chiếu:

1. Lewis, P. et al. (2020). Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks. *Advances in Neural Information Processing Systems 33*. [arXiv:2005.11401](https://arxiv.org/abs/2005.11401)
2. Edge, D. et al. (2024). From Local to Global: A GraphRAG Approach to Query-Focused Summarization. [arXiv:2404.16130](https://arxiv.org/abs/2404.16130)
3. Whiting, J. et al. (2024). Introducing DRIFT Search: Combining global and local search methods to improve quality and efficiency. [Microsoft Research Blog](https://www.microsoft.com/en-us/research/blog/introducing-drift-search-combining-global-and-local-search-methods-to-improve-quality-and-efficiency/), 31/10/2024.
4. Traag, V. A., Waltman, L., van Eck, N. J. (2019). From Louvain to Leiden: guaranteeing well-connected communities. *Scientific Reports*, 9, 5233. [Toàn văn](https://pmc.ncbi.nlm.nih.gov/articles/PMC6435756)
5. Blondel, V. D., Guillaume, J.-L., Lambiotte, R., Lefebvre, E. (2008). Fast unfolding of communities in large networks. *Journal of Statistical Mechanics*, P10008. [arXiv:0803.0476](https://arxiv.org/abs/0803.0476)
6. Newman, M. E. J. (2006). Modularity and community structure in networks. *PNAS*, 103(23), 8577–8582. [PubMed](https://pubmed.ncbi.nlm.nih.gov/16723398/)
7. Cormack, G. V., Clarke, C. L. A., Büttcher, S. (2009). Reciprocal Rank Fusion Outperforms Condorcet and Individual Rank Learning Methods. *SIGIR 2009*, 758–759. [Thông tin](https://research.google/pubs/pub36196/)
8. Malkov, Y. A., Yashunin, D. A. (2020). Efficient and Robust Approximate Nearest Neighbor Search Using Hierarchical Navigable Small World Graphs. *IEEE TPAMI*, 42(4), 824–836. [IEEE](https://ieeexplore.ieee.org/document/8594636). Báo cáo đang ghi năm 2018, là năm đăng trực tuyến.

### 7.4. Ngày bảo vệ

- Trước giờ trình bày, mở trang đồ thị và hỏi thử một câu để các dịch vụ thức dậy.
- Chuẩn bị sẵn 5–6 hội thoại đã có câu trả lời và một video quay màn hình, phòng khi Gemini báo 503.
- Không xử lý lại tài liệu trong ngày. Hạn mức Gemini làm mới khoảng 15:00 giờ Việt Nam.
- Không chạy Ollama bằng GPU trong Docker. Phép thử của tôi làm cả máy ảo Docker sập (mục 10).

---

## 8. Lộ trình đề xuất

Thứ tự này có chủ ý: phải sửa truy hồi nền trước, vì đo đóng góp của đồ thị trên một nền yếu sẽ không có ý nghĩa.

| Nhóm | Việc | Xong khi |
|---|---|---|
| **A. Hôm nay** | Cứu Aura và sao lưu; chạy lại worker để nạp bản sửa; tạo git cho ứng dụng Android | Mở được trang đồ thị; có bản sao lưu |
| **B. Sửa lỗi: đã xong 28/12** | Các mục "Đã sửa" ở 3.2, 3.6, 4.1 và 6.1 | Đạt: xoá rồi tải lên vẫn có thực thể; dựng với khoá API sai không mất báo cáo; `npm run test:graph` đạt 19/19 |
| **C. Truy hồi** | Tiêu đề trong embedding → BM25 → cách trộn → rerank; chạy lại 114 câu sau mỗi bước | Chế độ tự động không thua chỉ vector, kể cả khi tắt rerank |
| **D. Đồ thị đúng vai trò** | Bảng sự kiện cho câu so sánh; luật chặn gộp; đối chiếu số liệu trong báo cáo cộng đồng | Câu so sánh ba chi nhánh trả lời đủ; không còn số liệu không khớp nguồn |
| **E. Đánh giá, báo cáo** | Bộ câu so sánh và nhiều bước; bảng cắt bỏ thành phần; sửa các câu ở 7.1 | Mỗi nhận định trong báo cáo có số đo đi kèm |
| **F. Giao diện, tài liệu** | Bảng Markdown, nguồn D2, tương phản, README, tệp mẫu | Người khác cài được theo README |
| **G. Nếu còn thời gian** | CI, ảnh Docker gọn, báo cáo cộng đồng theo phòng ban, xem đường nối giữa hai thực thể | |

---

## 9. Đoạn mã sửa mẫu

Hai đoạn dưới đây chưa được ghép vào kho mã. Các đoạn mẫu cho lỗi ở 3.2 và 4.1 đã bỏ, vì bản sửa hoàn chỉnh nằm trong mã nguồn.

**1. BM25 cho tiếng Việt**. Đã đo riêng, chưa chạy trong ứng dụng. Dựng lại khi danh sách tài liệu thay đổi, không dựng cho từng câu hỏi.

```ts
function grams(text: string): string[] {
  const syllables = text.normalize("NFD").replace(/\p{Diacritic}/gu, "")
    .replace(/đ/gi, "d").toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return [...syllables, ...syllables.slice(1).map((s, i) => `${syllables[i]}_${s}`)];
}

export function buildBm25(docs: Array<{ id: string; title: string; content: string }>, k1 = 1.2, b = 0.75) {
  const df = new Map<string, number>();
  const rows = docs.map((d) => {
    const tokens = grams(`${d.title}\n${d.content}`);
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    for (const t of tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
    return { id: d.id, tf, length: tokens.length };
  });
  const average = rows.reduce((sum, r) => sum + r.length, 0) / Math.max(1, rows.length);
  // `allowed`: các đoạn người dùng được phép xem.
  return (query: string, allowed: Set<string>, limit = 30) =>
    rows
      .filter((r) => allowed.has(r.id))
      .map((r) => {
        let score = 0;
        for (const t of new Set(grams(query))) {
          const f = r.tf.get(t);
          if (!f) continue;
          const n = df.get(t)!;
          const idf = Math.log(1 + (rows.length - n + 0.5) / (n + 0.5));
          score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * r.length) / average));
        }
        return { id: r.id, score };
      })
      .filter((r) => r.score > 0)
      .sort((x, y) => y.score - x.score)
      .slice(0, limit);
}
```

**2. Tiêu đề trong embedding**, `src/lib/rag/pipeline.ts:275` (số dòng sau khi sửa). Hiệu quả đã đo ngoài ứng dụng, chưa chạy trong pipeline.

```ts
const vectors = await embedMany(missing.map((chunk) => `${source.title}\n${chunk.content}`));
```

---

## 10. Giới hạn và tác động của lần rà soát

**Chưa kiểm chứng được:**

- Đồ thị thật trên Aura, vì không truy cập được. Số liệu về đồ thị thật lấy từ Postgres và nhật ký. Bản sửa đã chạy với Neo4j 5.26 Community, chưa chạy với Aura.
- Khả năng khai thác thực tế của 8 cảnh báo `npm audit`.
- Hiệu quả của các đề xuất ở 3.4 đến 3.7, phần rerank và thứ tự kết quả đồ thị. Đây là hướng đi, chưa có số đo.
- Ứng dụng Android khi chạy thật, và Ollama bản cài trên Windows.
- Các phép đo truy hồi dùng 22, 30 hoặc 114 câu, do script sinh ra từ bộ quy chế mẫu. Kết quả trên tài liệu thật có thể khác.

**Tác động tới máy và tài khoản:**

- Lúc 00:01 ngày 28/12, phép thử Ollama bằng GPU của tôi làm máy ảo Docker sập. Hai container của bạn (`9router-service`, `cocoindex-code`) dừng theo rồi tự khởi động lại. Nhật ký Windows không có lỗi phần cứng.
- Lúc 00:25, hai container đó nhận lệnh dừng, không phải từ tôi. Hiện cả hai đã chạy lại.
- Đã dùng khoảng 580/1.000 lượt embedding Gemini của ngày và một số lượt gọi LLM, bằng khoá của dự án.
- Mọi container, volume, mạng và ảnh Docker tôi tạo đã được xoá. Bộ nhớ đệm build còn 8,0 GB, một phần do tôi tạo; dọn bằng `docker builder prune` nếu cần chỗ trống.
- Lần rà soát chỉ thêm tệp báo cáo này. Sau khi bạn đồng ý, tôi sửa nhóm lỗi B ngay trong kho mã: 33 tệp thay đổi, 5 tệp mới (`docker-compose.test.yml`, `scripts/test-graph.ts`, `document-state.ts`, `merge-groups.ts`, `citation-marks.ts`).
- Cấu trúc CSDL không đổi, không cần chạy migration. Neo4j có thêm một nút `WriteLock` làm khoá ghi.
