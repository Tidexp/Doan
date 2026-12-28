"""
Sinh bộ tài liệu doanh nghiệp giả lập để kiểm thử hiệu năng và độ chính xác.

    python -I scripts/bench/gen_corpus.py            # -> eval/bench-corpus/

Mỗi tài liệu là một quy chế/quy trình chia Chương/Điều, mỗi Điều chứa một
"sự kiện" có giá trị sinh ngẫu nhiên (có seed), nên biết trước đáp án:

  eval/bench-corpus/manifest.json   danh sách tệp: tiêu đề, phòng ban, đợt nạp
  eval/questions-bench.json         câu hỏi + tài liệu/đáp án mong đợi (cho eval:rag)
  eval/bench-truth.json             cặp mâu thuẫn và cặp trùng lặp đã cài sẵn

Bộ dữ liệu cố ý chứa những thứ khó:
  - cùng một quy chế cho 3 chi nhánh, giá trị khác nhau (không phải mâu thuẫn)
  - quy định ban hành 2024 và 2025, đổi 2-3 giá trị (mâu thuẫn thật)
  - bản sao một số tài liệu ở định dạng khác (trùng lặp thật)
  - hai sổ tay lớn (~100 Điều) để đo tài liệu dài
"""
import json
import random
import re
import sys
from pathlib import Path

from docx import Document

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "eval" / "bench-corpus"
COMPANY = "Công ty Cổ phần Công nghệ An Phát"

UNITS = [
    "Phòng Hành chính – Nhân sự", "Phòng Kế toán", "Phòng Công nghệ thông tin",
    "Phòng Pháp chế", "Phòng Mua hàng", "Phòng Chăm sóc khách hàng",
    "Phòng Kiểm soát nội bộ", "Ban Giám đốc chi nhánh", "Phòng Kinh doanh",
]

FILLER = [
    "Trưởng các đơn vị có trách nhiệm phổ biến nội dung này tới toàn bộ nhân viên thuộc quyền quản lý.",
    "Trường hợp phát sinh vướng mắc, người lao động báo cáo bằng văn bản cho quản lý trực tiếp để được hướng dẫn.",
    "Hồ sơ, chứng từ liên quan được lưu trữ theo quy định về lưu trữ tài liệu nội bộ của công ty.",
    "Mọi thay đổi so với quy định này phải được cấp có thẩm quyền phê duyệt trước khi thực hiện.",
    "Việc thực hiện phải bảo đảm tính minh bạch, đúng mục đích và tiết kiệm chi phí.",
    "Người vi phạm tuỳ theo mức độ sẽ bị xử lý kỷ luật theo nội quy lao động hiện hành.",
    "Các biểu mẫu kèm theo được đăng tải trên cổng thông tin nội bộ và cập nhật định kỳ.",
    "Đơn vị đầu mối tổng hợp kết quả thực hiện và báo cáo Ban Giám đốc theo quý.",
    "Nhân viên mới được hướng dẫn nội dung này trong tuần đầu tiên làm việc.",
    "Quy định này không áp dụng đối với cộng tác viên và nhân sự thuê ngoài, trừ khi hợp đồng có thỏa thuận khác.",
    "Thông tin cá nhân thu thập trong quá trình thực hiện được bảo mật theo chính sách bảo vệ dữ liệu.",
    "Kết quả thực hiện là một trong các căn cứ đánh giá mức độ hoàn thành nhiệm vụ của đơn vị.",
    "Quản lý trực tiếp chịu trách nhiệm kiểm tra, đôn đốc việc tuân thủ trong phạm vi đơn vị mình.",
    "Các trường hợp đặc biệt do Giám đốc xem xét, quyết định trên cơ sở đề xuất của đơn vị liên quan.",
    "Việc trao đổi, phối hợp giữa các đơn vị được thực hiện qua hệ thống văn bản điện tử.",
    "Đề xuất sửa đổi, bổ sung được gửi về đơn vị soạn thảo trước ngày 15 của tháng cuối quý.",
    "Thời hạn tính theo ngày làm việc, không bao gồm ngày nghỉ hằng tuần và ngày nghỉ lễ, Tết.",
    "Nhân viên có quyền phản ánh, kiến nghị nếu nhận thấy việc áp dụng chưa phù hợp với thực tế.",
    "Bộ phận Kiểm soát nội bộ thực hiện kiểm tra định kỳ hoặc đột xuất việc tuân thủ quy định.",
    "Chi phí phát sinh được hạch toán vào ngân sách hoạt động của đơn vị đề xuất.",
    "Các văn bản trước đây trái với nội dung này đều bị bãi bỏ.",
    "Đơn vị soạn thảo có trách nhiệm rà soát, cập nhật nội dung ít nhất mỗi năm một lần.",
    "Nhân viên ký xác nhận đã đọc và hiểu quy định trên hệ thống quản trị nhân sự.",
    "Mọi khiếu nại liên quan được giải quyết theo quy trình giải quyết khiếu nại nội bộ.",
    "Khuyến khích các sáng kiến cải tiến giúp nâng cao hiệu quả thực hiện quy định.",
    "Việc ủy quyền phải được lập thành văn bản và nêu rõ phạm vi, thời hạn ủy quyền.",
    "Báo cáo tổng hợp được gửi kèm bảng số liệu chi tiết theo mẫu thống nhất.",
    "Trường hợp khẩn cấp, quản lý có thể chấp thuận bằng tin nhắn và bổ sung văn bản sau.",
    "Hệ thống phần mềm ghi nhận lịch sử thao tác để phục vụ công tác hậu kiểm.",
    "Đơn vị liên quan phối hợp chặt chẽ để bảo đảm tiến độ và chất lượng công việc.",
]


def money(lo, hi, step):
    def f(rng):
        v = rng.randrange(lo, hi + 1, step)
        return f"{v:,}".replace(",", ".") + " đồng"
    return f


def num(lo, hi, unit, step=1):
    return lambda rng: f"{rng.randrange(lo, hi + 1, step)} {unit}"


def pick(*options):
    return lambda rng: rng.choice(options)


UNIT = pick(*UNITS)

# Mỗi lĩnh vực: (tên, phòng ban sở hữu, [(tiêu đề Điều, câu chứa sự kiện, câu hỏi, slot, slot_gen)])
# {v} trong câu = giá trị; {scope} trong câu hỏi = phạm vi áp dụng.
DOMAINS = {
    "cong-tac-phi": ("Quy chế công tác phí", "hr", [
        ("Phụ cấp lưu trú", "Người được cử đi công tác được hưởng phụ cấp lưu trú {v} mỗi ngày công tác.", "Mức phụ cấp lưu trú mỗi ngày khi đi công tác của {scope} là bao nhiêu?", money(150000, 400000, 10000)),
        ("Tiền thuê phòng nghỉ", "Mức khoán tiền thuê phòng nghỉ tối đa là {v} mỗi đêm.", "Mức khoán tiền thuê phòng nghỉ tối đa mỗi đêm theo {scope} là bao nhiêu?", money(500000, 1500000, 50000)),
        ("Hạn thanh toán", "Hồ sơ thanh toán công tác phí phải nộp trong vòng {v} kể từ ngày kết thúc chuyến công tác.", "Hồ sơ thanh toán công tác phí phải nộp trong bao lâu theo {scope}?", num(3, 15, "ngày làm việc")),
        ("Phê duyệt chuyến công tác dài ngày", "Chuyến công tác trên 5 ngày phải được {v} phê duyệt trước khi khởi hành.", "Theo {scope}, đơn vị nào phê duyệt chuyến công tác trên 5 ngày?", UNIT),
        ("Phương tiện đi lại", "Nhân viên được đi máy bay khi quãng đường một chiều từ {v} trở lên.", "Theo {scope}, quãng đường một chiều tối thiểu để được đi máy bay là bao nhiêu?", num(300, 900, "km", 50)),
        ("Tạm ứng", "Mức tạm ứng tối đa cho một chuyến công tác là {v}.", "Mức tạm ứng tối đa cho một chuyến công tác theo {scope} là bao nhiêu?", money(3000000, 20000000, 1000000)),
        ("Công tác nước ngoài", "Chuyến công tác nước ngoài phải đăng ký trước ít nhất {v}.", "Theo {scope}, chuyến công tác nước ngoài phải đăng ký trước bao lâu?", num(7, 30, "ngày")),
    ]),
    "lam-viec-tu-xa": ("Quy định làm việc từ xa", "hr", [
        ("Số ngày làm việc từ xa", "Mỗi nhân viên được làm việc từ xa tối đa {v} mỗi tuần.", "Theo {scope}, nhân viên được làm việc từ xa tối đa bao nhiêu ngày mỗi tuần?", num(1, 3, "ngày")),
        ("Đăng ký", "Nhân viên đăng ký làm việc từ xa trên hệ thống trước ít nhất {v}.", "Theo {scope}, phải đăng ký làm việc từ xa trước bao lâu?", num(12, 72, "giờ", 12)),
        ("Hỗ trợ chi phí", "Công ty hỗ trợ chi phí internet {v} mỗi tháng cho nhân viên làm việc từ xa thường xuyên.", "Mức hỗ trợ chi phí internet hằng tháng khi làm việc từ xa theo {scope} là bao nhiêu?", money(100000, 500000, 50000)),
        ("Khung giờ trực tuyến", "Trong ngày làm việc từ xa, nhân viên phải trực tuyến liên tục từ {v}.", "Theo {scope}, khung giờ bắt buộc trực tuyến khi làm việc từ xa là gì?", pick("8 giờ 30 đến 11 giờ 30", "9 giờ đến 11 giờ 30", "8 giờ đến 11 giờ", "13 giờ 30 đến 16 giờ 30")),
        ("Phê duyệt", "Đăng ký làm việc từ xa dài hạn do {v} phê duyệt.", "Theo {scope}, đơn vị nào phê duyệt đăng ký làm việc từ xa dài hạn?", UNIT),
        ("Thiết bị", "Nhân viên làm việc từ xa phải kết nối qua VPN và khóa màn hình sau {v} không thao tác.", "Theo {scope}, màn hình phải tự khóa sau bao lâu không thao tác khi làm việc từ xa?", num(3, 15, "phút")),
    ]),
    "mua-sam": ("Quy trình mua sắm", "legal", [
        ("Báo giá cạnh tranh", "Gói mua sắm có giá trị từ {v} trở lên phải có tối thiểu ba báo giá.", "Theo {scope}, gói mua sắm từ bao nhiêu thì phải có ba báo giá?", money(10000000, 100000000, 5000000)),
        ("Thẩm quyền phê duyệt", "Gói mua sắm trên 200 triệu đồng do {v} phê duyệt.", "Theo {scope}, gói mua sắm trên 200 triệu đồng do ai phê duyệt?", UNIT),
        ("Thời hạn xử lý", "Đề nghị mua sắm hợp lệ được xử lý trong vòng {v}.", "Đề nghị mua sắm được xử lý trong bao lâu theo {scope}?", num(3, 12, "ngày làm việc")),
        ("Thẩm định nhà cung cấp", "{v} chịu trách nhiệm thẩm định năng lực nhà cung cấp mới.", "Theo {scope}, đơn vị nào thẩm định năng lực nhà cung cấp mới?", UNIT),
        ("Lưu hồ sơ", "Hồ sơ mua sắm được lưu trữ tối thiểu {v}.", "Hồ sơ mua sắm được lưu trữ tối thiểu bao lâu theo {scope}?", num(3, 10, "năm")),
        ("Tạm ứng nhà cung cấp", "Mức tạm ứng cho nhà cung cấp không vượt quá {v} giá trị hợp đồng.", "Theo {scope}, mức tạm ứng cho nhà cung cấp tối đa bao nhiêu phần trăm giá trị hợp đồng?", num(10, 50, "%", 5)),
    ]),
    "su-co-cntt": ("Quy trình xử lý sự cố công nghệ thông tin", "engineering", [
        ("Sự cố mức 1", "Sự cố mức 1 (ngừng hệ thống trọng yếu) phải được phản hồi trong vòng {v}.", "Theo {scope}, sự cố mức 1 phải được phản hồi trong bao lâu?", num(5, 30, "phút", 5)),
        ("Sự cố mức 2", "Sự cố mức 2 được phản hồi trong vòng {v}.", "Theo {scope}, thời gian phản hồi sự cố mức 2 là bao lâu?", num(1, 8, "giờ")),
        ("Đường dây nóng", "Nhân viên báo sự cố qua số nội bộ {v} hoặc cổng hỗ trợ.", "Số máy nội bộ để báo sự cố công nghệ thông tin theo {scope} là gì?", lambda r: str(r.randrange(1000, 9999))),
        ("Mục tiêu khôi phục", "Thời gian khôi phục mục tiêu (RTO) cho hệ thống trọng yếu là {v}.", "RTO cho hệ thống trọng yếu theo {scope} là bao nhiêu?", num(1, 12, "giờ")),
        ("Trực sự cố", "{v} bố trí nhân sự trực sự cố ngoài giờ hành chính.", "Theo {scope}, đơn vị nào bố trí trực sự cố ngoài giờ?", UNIT),
        ("Báo cáo sau sự cố", "Báo cáo phân tích nguyên nhân sự cố phải hoàn thành trong {v}.", "Theo {scope}, báo cáo phân tích nguyên nhân sự cố phải xong trong bao lâu?", num(2, 10, "ngày làm việc")),
    ]),
    "bao-mat": ("Chính sách bảo mật thông tin", "engineering", [
        ("Độ dài mật khẩu", "Mật khẩu tài khoản nội bộ phải có tối thiểu {v}.", "Theo {scope}, mật khẩu phải có tối thiểu bao nhiêu ký tự?", num(8, 16, "ký tự")),
        ("Chu kỳ đổi mật khẩu", "Mật khẩu phải được thay đổi định kỳ {v} một lần.", "Theo {scope}, mật khẩu phải đổi định kỳ bao lâu một lần?", num(30, 180, "ngày", 30)),
        ("Khóa tài khoản", "Tài khoản bị khóa tạm thời sau {v} đăng nhập sai liên tiếp.", "Theo {scope}, tài khoản bị khóa sau bao nhiêu lần đăng nhập sai?", num(3, 10, "lần")),
        ("Nhật ký hệ thống", "Nhật ký truy cập hệ thống được lưu giữ tối thiểu {v}.", "Theo {scope}, nhật ký truy cập được lưu giữ tối thiểu bao lâu?", num(90, 730, "ngày", 30)),
        ("Đào tạo an toàn thông tin", "Nhân viên tham gia đào tạo nhận thức an toàn thông tin {v} mỗi năm.", "Theo {scope}, nhân viên phải đào tạo an toàn thông tin bao nhiêu lần mỗi năm?", num(1, 4, "lần")),
        ("Báo cáo lộ lọt", "Nghi ngờ lộ lọt dữ liệu phải báo cho {v} ngay khi phát hiện.", "Theo {scope}, nghi ngờ lộ lọt dữ liệu phải báo cho đơn vị nào?", UNIT),
    ]),
    "dao-tao": ("Quy chế đào tạo và phát triển", "hr", [
        ("Giờ đào tạo tối thiểu", "Mỗi nhân viên phải hoàn thành tối thiểu {v} đào tạo mỗi năm.", "Theo {scope}, mỗi nhân viên phải đào tạo tối thiểu bao nhiêu giờ mỗi năm?", num(16, 80, "giờ", 4)),
        ("Hỗ trợ học phí", "Công ty hỗ trợ {v} học phí cho các khóa học bên ngoài được phê duyệt.", "Theo {scope}, công ty hỗ trợ bao nhiêu phần trăm học phí khóa học bên ngoài?", num(30, 100, "%", 10)),
        ("Cam kết làm việc", "Nhân viên được hỗ trợ trên 20 triệu đồng phải cam kết làm việc tối thiểu {v} sau khóa học.", "Theo {scope}, nhân viên được hỗ trợ trên 20 triệu đồng phải cam kết làm việc bao lâu?", num(6, 36, "tháng", 6)),
        ("Đăng ký khóa học", "Nhu cầu đào tạo năm sau được đăng ký trước {v}.", "Theo {scope}, nhu cầu đào tạo năm sau phải đăng ký trước ngày nào?", pick("ngày 15 tháng 11", "ngày 30 tháng 11", "ngày 1 tháng 12", "ngày 15 tháng 12", "ngày 31 tháng 10")),
        ("Đơn vị tổ chức", "{v} là đầu mối xây dựng kế hoạch đào tạo hằng năm.", "Theo {scope}, đơn vị nào là đầu mối xây dựng kế hoạch đào tạo?", UNIT),
    ]),
    "an-toan-lao-dong": ("Quy định an toàn lao động", "hr", [
        ("Khám sức khỏe", "Người lao động được khám sức khỏe định kỳ {v} mỗi năm.", "Theo {scope}, người lao động được khám sức khỏe định kỳ mấy lần mỗi năm?", num(1, 2, "lần")),
        ("Diễn tập phòng cháy", "Diễn tập phòng cháy chữa cháy được tổ chức {v} mỗi năm.", "Theo {scope}, diễn tập phòng cháy chữa cháy tổ chức mấy lần mỗi năm?", num(1, 4, "lần")),
        ("Phụ trách an toàn", "{v} phụ trách công tác an toàn, vệ sinh lao động.", "Theo {scope}, đơn vị nào phụ trách an toàn, vệ sinh lao động?", UNIT),
        ("Báo cáo tai nạn", "Tai nạn lao động phải được báo cáo trong vòng {v} kể từ khi xảy ra.", "Theo {scope}, tai nạn lao động phải báo cáo trong bao lâu?", num(2, 24, "giờ", 2)),
        ("Trang bị bảo hộ", "Trang phục bảo hộ được cấp phát {v} một lần.", "Theo {scope}, trang phục bảo hộ được cấp phát bao lâu một lần?", num(6, 24, "tháng", 6)),
    ]),
    "hop-dong": ("Quy trình phê duyệt hợp đồng", "legal", [
        ("Rà soát pháp lý", "Hợp đồng có giá trị từ {v} trở lên phải được Phòng Pháp chế rà soát.", "Theo {scope}, hợp đồng từ bao nhiêu phải qua Phòng Pháp chế rà soát?", money(50000000, 500000000, 50000000)),
        ("Thời hạn rà soát", "Phòng Pháp chế hoàn thành rà soát trong {v}.", "Theo {scope}, thời hạn rà soát hợp đồng là bao lâu?", num(2, 10, "ngày làm việc")),
        ("Thẩm quyền ký", "Hợp đồng trên 2 tỷ đồng do {v} ký hoặc ủy quyền ký.", "Theo {scope}, hợp đồng trên 2 tỷ đồng do ai ký?", pick("Tổng Giám đốc", "Giám đốc chi nhánh", "Phó Tổng Giám đốc phụ trách kinh doanh", "Chủ tịch Hội đồng quản trị")),
        ("Lưu bản gốc", "Bản gốc hợp đồng được lưu tại {v}.", "Theo {scope}, bản gốc hợp đồng được lưu ở đâu?", UNIT),
        ("Gia hạn", "Đề nghị gia hạn hợp đồng phải gửi trước ngày hết hạn ít nhất {v}.", "Theo {scope}, đề nghị gia hạn hợp đồng phải gửi trước bao lâu?", num(15, 60, "ngày", 5)),
    ]),
    "cham-soc-khach-hang": ("Chính sách chăm sóc khách hàng", "sales", [
        ("Phản hồi khiếu nại", "Mọi khiếu nại của khách hàng phải được phản hồi lần đầu trong vòng {v}.", "Theo {scope}, khiếu nại phải được phản hồi lần đầu trong bao lâu?", num(2, 24, "giờ", 2)),
        ("Giải quyết khiếu nại", "Khiếu nại được giải quyết dứt điểm trong tối đa {v}.", "Theo {scope}, khiếu nại phải giải quyết dứt điểm trong bao lâu?", num(3, 15, "ngày làm việc")),
        ("Khách hàng thân thiết", "Khách hàng thân thiết được chiết khấu {v} trên mỗi đơn hàng.", "Theo {scope}, khách hàng thân thiết được chiết khấu bao nhiêu?", num(2, 15, "%")),
        ("Tổng đài", "Tổng đài chăm sóc khách hàng hoạt động từ {v} hằng ngày.", "Theo {scope}, tổng đài chăm sóc khách hàng hoạt động khung giờ nào?", pick("7 giờ đến 22 giờ", "8 giờ đến 20 giờ", "7 giờ 30 đến 21 giờ", "8 giờ đến 17 giờ 30")),
        ("Khảo sát hài lòng", "Khảo sát mức độ hài lòng của khách hàng được thực hiện {v} một lần.", "Theo {scope}, khảo sát mức độ hài lòng thực hiện bao lâu một lần?", num(1, 6, "tháng")),
    ]),
    "tai-san": ("Quy định quản lý tài sản", "legal", [
        ("Kiểm kê", "Tài sản được kiểm kê {v} mỗi năm.", "Theo {scope}, tài sản được kiểm kê mấy lần mỗi năm?", num(1, 4, "lần")),
        ("Tài sản cố định", "Tài sản có nguyên giá từ {v} trở lên được ghi nhận là tài sản cố định.", "Theo {scope}, tài sản từ bao nhiêu thì là tài sản cố định?", money(10000000, 30000000, 1000000)),
        ("Khấu hao máy tính", "Máy tính xách tay được khấu hao trong {v}.", "Theo {scope}, máy tính xách tay khấu hao trong bao lâu?", num(2, 5, "năm")),
        ("Quản lý tài sản", "{v} quản lý sổ theo dõi tài sản.", "Theo {scope}, đơn vị nào quản lý sổ theo dõi tài sản?", UNIT),
        ("Báo mất tài sản", "Mất tài sản phải được báo cáo trong vòng {v}.", "Theo {scope}, mất tài sản phải báo cáo trong bao lâu?", num(4, 48, "giờ", 4)),
    ]),
    "luong-thuong": ("Quy chế lương thưởng", "hr", [
        ("Ngày trả lương", "Lương được chi trả vào {v} hằng tháng.", "Theo {scope}, lương được trả vào ngày nào hằng tháng?", pick("ngày 5", "ngày 7", "ngày 10", "ngày 15", "ngày 25")),
        ("Thưởng tháng 13", "Nhân viên làm việc đủ 12 tháng được thưởng tháng lương thứ 13 bằng {v} lương cơ bản.", "Theo {scope}, thưởng tháng 13 bằng bao nhiêu lần lương cơ bản?", pick("1,0 lần", "1,5 lần", "2,0 lần", "0,5 lần")),
        ("Xét tăng lương", "Việc xét tăng lương được thực hiện {v} mỗi năm.", "Theo {scope}, xét tăng lương mấy lần mỗi năm?", num(1, 2, "lần")),
        ("Phụ cấp ăn trưa", "Phụ cấp ăn trưa là {v} mỗi ngày làm việc.", "Theo {scope}, phụ cấp ăn trưa mỗi ngày là bao nhiêu?", money(25000, 60000, 5000)),
        ("Phụ cấp điện thoại", "Nhân viên kinh doanh được phụ cấp điện thoại {v} mỗi tháng.", "Theo {scope}, phụ cấp điện thoại hằng tháng của nhân viên kinh doanh là bao nhiêu?", money(200000, 800000, 50000)),
    ]),
    "email-du-lieu": ("Quy định sử dụng email và dữ liệu", "engineering", [
        ("Dung lượng hộp thư", "Mỗi hộp thư được cấp dung lượng {v}.", "Theo {scope}, mỗi hộp thư được cấp dung lượng bao nhiêu?", num(10, 100, "GB", 10)),
        ("Tệp đính kèm", "Tệp đính kèm gửi ra ngoài không vượt quá {v}.", "Theo {scope}, tệp đính kèm gửi ra ngoài tối đa bao nhiêu?", num(10, 50, "MB", 5)),
        ("Lưu trữ email", "Thư điện tử công việc được lưu trữ tối thiểu {v}.", "Theo {scope}, thư điện tử được lưu trữ tối thiểu bao lâu?", num(2, 10, "năm")),
        ("Chia sẻ dữ liệu", "Dữ liệu mật chỉ được chia sẻ ra ngoài khi có phê duyệt của {v}.", "Theo {scope}, chia sẻ dữ liệu mật ra ngoài cần phê duyệt của đơn vị nào?", UNIT),
        ("Sao lưu", "Dữ liệu trên máy chủ tệp được sao lưu {v}.", "Theo {scope}, dữ liệu máy chủ tệp được sao lưu với tần suất nào?", pick("hằng ngày", "hai lần mỗi ngày", "hằng tuần", "mỗi 6 giờ")),
    ]),
    # Quy định toàn công ty, có hai phiên bản 2024 / 2025.
    "noi-quy": ("Nội quy lao động", "hr", [
        ("Giờ làm việc", "Giờ làm việc buổi sáng bắt đầu từ {v}.", "Theo {scope}, giờ làm việc buổi sáng bắt đầu lúc mấy giờ?", pick("7 giờ 30", "8 giờ", "8 giờ 30")),
        ("Nghỉ phép năm", "Người lao động làm đủ 12 tháng được nghỉ phép năm {v} hưởng nguyên lương.", "Theo {scope}, người lao động được nghỉ phép năm bao nhiêu ngày?", num(12, 18, "ngày")),
        ("Đi muộn", "Đi muộn quá 3 lần trong tháng bị trừ {v} vào thu nhập.", "Theo {scope}, đi muộn quá 3 lần trong tháng bị trừ bao nhiêu?", money(100000, 500000, 50000)),
        ("Thử việc", "Thời gian thử việc đối với nhân viên chuyên môn là {v}.", "Theo {scope}, thời gian thử việc của nhân viên chuyên môn là bao lâu?", num(30, 60, "ngày", 15)),
        ("Nghỉ ốm", "Nghỉ ốm từ {v} trở lên phải có giấy xác nhận của cơ sở y tế.", "Theo {scope}, nghỉ ốm từ bao nhiêu ngày phải có giấy xác nhận y tế?", num(2, 3, "ngày")),
        ("Trang phục", "Thứ Hai hằng tuần nhân viên mặc đồng phục; các ngày khác mặc {v}.", "Theo {scope}, các ngày không phải thứ Hai nhân viên mặc gì?", pick("trang phục công sở lịch sự", "trang phục tự do lịch sự", "áo sơ mi và quần âu")),
    ]),
    "phuc-loi": ("Chính sách phúc lợi", "hr", [
        ("Bảo hiểm sức khỏe", "Nhân viên chính thức được mua bảo hiểm sức khỏe với hạn mức {v} mỗi năm.", "Theo {scope}, hạn mức bảo hiểm sức khỏe mỗi năm là bao nhiêu?", money(50000000, 200000000, 10000000)),
        ("Quà sinh nhật", "Mỗi nhân viên nhận quà sinh nhật trị giá {v}.", "Theo {scope}, quà sinh nhật nhân viên trị giá bao nhiêu?", money(300000, 1000000, 100000)),
        ("Du lịch", "Công ty tổ chức du lịch hằng năm với ngân sách {v} mỗi người.", "Theo {scope}, ngân sách du lịch hằng năm mỗi người là bao nhiêu?", money(3000000, 10000000, 500000)),
        ("Hiếu hỉ", "Nhân viên kết hôn được hỗ trợ {v}.", "Theo {scope}, nhân viên kết hôn được hỗ trợ bao nhiêu?", money(1000000, 5000000, 500000)),
        ("Nghỉ thêm", "Nhân viên thâm niên trên 5 năm được nghỉ thêm {v} mỗi năm.", "Theo {scope}, nhân viên thâm niên trên 5 năm được nghỉ thêm bao nhiêu ngày?", num(1, 5, "ngày")),
    ]),
    "tiep-khach": ("Quy định chi tiêu tiếp khách", "sales", [
        ("Định mức tiếp khách", "Chi tiếp khách không vượt quá {v} mỗi khách mỗi bữa.", "Theo {scope}, chi tiếp khách tối đa mỗi khách mỗi bữa là bao nhiêu?", money(300000, 1500000, 100000)),
        ("Quà tặng đối tác", "Quà tặng đối tác có giá trị tối đa {v} mỗi lần.", "Theo {scope}, quà tặng đối tác tối đa bao nhiêu mỗi lần?", money(500000, 3000000, 250000)),
        ("Phê duyệt trước", "Bữa tiếp khách trên 10 triệu đồng phải được {v} phê duyệt trước.", "Theo {scope}, bữa tiếp khách trên 10 triệu đồng do ai phê duyệt trước?", UNIT),
        ("Hóa đơn", "Chứng từ tiếp khách phải nộp trong vòng {v}.", "Theo {scope}, chứng từ tiếp khách phải nộp trong bao lâu?", num(3, 10, "ngày làm việc")),
    ]),
    "danh-gia": ("Quy định đánh giá hiệu suất", "hr", [
        ("Chu kỳ đánh giá", "Hiệu suất được đánh giá {v} một lần.", "Theo {scope}, hiệu suất được đánh giá bao lâu một lần?", pick("3 tháng", "6 tháng", "12 tháng")),
        ("Thang điểm", "Kết quả đánh giá xếp theo {v} mức.", "Theo {scope}, kết quả đánh giá có bao nhiêu mức?", pick("4", "5", "3")),
        ("Tỷ lệ xuất sắc", "Tỷ lệ nhân viên xếp loại xuất sắc không vượt quá {v} mỗi đơn vị.", "Theo {scope}, tỷ lệ xếp loại xuất sắc tối đa là bao nhiêu?", num(10, 25, "%", 5)),
        ("Khiếu nại kết quả", "Nhân viên được khiếu nại kết quả đánh giá trong vòng {v}.", "Theo {scope}, nhân viên được khiếu nại kết quả đánh giá trong bao lâu?", num(5, 15, "ngày")),
    ]),
    "bao-hanh": ("Chính sách bảo hành sản phẩm", "sales", [
        ("Thời hạn bảo hành phần mềm", "Sản phẩm phần mềm được bảo hành {v} kể từ ngày nghiệm thu.", "Theo {scope}, phần mềm được bảo hành bao lâu?", num(6, 24, "tháng", 6)),
        ("Thời hạn bảo hành thiết bị", "Thiết bị phần cứng được bảo hành {v}.", "Theo {scope}, thiết bị phần cứng được bảo hành bao lâu?", num(12, 36, "tháng", 12)),
        ("Phản hồi bảo hành", "Yêu cầu bảo hành được tiếp nhận và phản hồi trong {v}.", "Theo {scope}, yêu cầu bảo hành được phản hồi trong bao lâu?", num(4, 48, "giờ", 4)),
        ("Đổi mới", "Thiết bị lỗi do nhà sản xuất được đổi mới trong {v} đầu tiên.", "Theo {scope}, thiết bị lỗi được đổi mới trong bao lâu đầu tiên?", num(7, 30, "ngày")),
    ]),
}

BRANCH_DOMAINS = ["cong-tac-phi", "lam-viec-tu-xa", "mua-sam", "su-co-cntt", "bao-mat", "dao-tao",
                  "an-toan-lao-dong", "hop-dong", "cham-soc-khach-hang", "tai-san", "luong-thuong", "email-du-lieu"]
VERSIONED = ["noi-quy", "phuc-loi", "tiep-khach", "danh-gia", "bao-hanh"]
BRANCHES = ["Hà Nội", "Đà Nẵng", "TP. Hồ Chí Minh"]
SUBSIDIARIES = ["An Phát Logistics", "An Phát Software"]


def slug(text):
    t = text.lower().replace("đ", "d")
    import unicodedata
    t = unicodedata.normalize("NFD", t)
    t = "".join(c for c in t if unicodedata.category(c) != "Mn")
    return re.sub(r"[^a-z0-9]+", "-", t).strip("-")


def fill(rng, n):
    return " ".join(rng.sample(FILLER, n))


def build(domain_key, scope_title, scope_text, scope_q, seed, overrides=None, filler=(2, 4)):
    """Return (title, articles, facts) for one document instance."""
    name, dept, clauses = DOMAINS[domain_key]
    rng = random.Random(seed)
    values = {i: gen(random.Random(f"{seed}:{i}")) for i, (_, _, _, gen) in enumerate(clauses)}
    for i, value in (overrides or {}).items():
        values[i] = value
    articles = [("Phạm vi và đối tượng áp dụng",
                 f"Quy định này áp dụng cho toàn bộ người lao động của {scope_text} thuộc {COMPANY}. " + fill(rng, 2))]
    facts = []
    for i, (title, sentence, question, _) in enumerate(clauses):
        body = sentence.format(v=values[i])
        body = body[0].upper() + body[1:]
        text = " ".join([fill(rng, 1), body, fill(rng, rng.randint(*filler))])
        articles.append((title, text))
        # "4" alone is also in "Điều 4": a question expects the word after it as well.
        stated = re.search(r"\{v\} \w+", sentence)[0].format(v=values[i]) if len(values[i]) == 1 else values[i]
        facts.append({"clause": title, "question": question.format(scope=scope_q), "value": values[i], "stated": stated,
                      "type": "relational" if values[i] in UNITS else "factual", "index": i})
    articles.append(("Hiệu lực thi hành", f"Quy định này có hiệu lực kể từ ngày ký. {fill(rng, 2)}"))
    return f"{name} – {scope_title}", dept, articles, facts


def to_markdown(title, articles, intro):
    lines = [f"# {title}", "", intro, ""]
    half = len(articles) // 2
    for n, (head, text) in enumerate(articles, 1):
        if n == 1:
            lines += ["## Chương I. Quy định chung", ""]
        if n == half + 1:
            lines += ["## Chương II. Nội dung cụ thể", ""]
        lines += [f"### Điều {n}. {head}", "", text, ""]
    return "\n".join(lines)


def to_docx(path, title, articles, intro):
    doc = Document()
    doc.add_heading(title, 0)
    doc.add_paragraph(intro)
    half = len(articles) // 2
    for n, (head, text) in enumerate(articles, 1):
        if n == 1:
            doc.add_heading("Chương I. Quy định chung", 1)
        if n == half + 1:
            doc.add_heading("Chương II. Nội dung cụ thể", 1)
        doc.add_heading(f"Điều {n}. {head}", 2)
        doc.add_paragraph(text)
    doc.save(path)


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    OUT.mkdir(parents=True, exist_ok=True)
    for f in OUT.iterdir():
        f.unlink()
    docs = []  # {title, dept, articles, facts, intro, key}

    for d in BRANCH_DOMAINS:
        for b in BRANCHES:
            t, dept, arts, facts = build(d, f"Chi nhánh {b}", f"Chi nhánh {b}", f"quy định của chi nhánh {b}", f"{d}:{b}")
            docs.append(dict(key=f"{d}:{b}", title=t, dept=dept, articles=arts, facts=facts,
                             intro=f"Ban hành kèm theo quyết định của Giám đốc Chi nhánh {b}, {COMPANY}."))

    truth = {"conflicts": [], "duplicates": []}
    for d in VERSIONED:
        clauses = DOMAINS[d][2]
        base = f"{d}:2024"
        _, _, _, old_facts = build(d, "ban hành năm 2024", "toàn công ty", "", base)
        rng = random.Random(f"{d}:changes")
        changed = rng.sample(range(len(clauses)), 2)
        overrides = {}
        for i in changed:
            old = old_facts[i]["value"]
            for attempt in range(50):
                new = clauses[i][3](random.Random(f"{d}:new:{i}:{attempt}"))
                if new != old:
                    break
            overrides[i] = new
        for year, ov in (("2024", None), ("2025", overrides)):
            t, dept, arts, facts = build(d, f"ban hành năm {year}", "toàn công ty", f"quy định năm {year} của toàn công ty", base, ov)
            docs.append(dict(key=f"{d}:{year}", title=t, dept=dept, articles=arts, facts=facts,
                             intro=f"Ban hành kèm theo quyết định của Tổng Giám đốc {COMPANY} năm {year}."))
        for i in changed:
            truth["conflicts"].append({"left": f"{DOMAINS[d][0]} – ban hành năm 2024", "right": f"{DOMAINS[d][0]} – ban hành năm 2025",
                                       "clause": clauses[i][0], "old": old_facts[i]["value"], "new": overrides[i]})

    # Sổ tay lớn của công ty con: mọi lĩnh vực trong một tài liệu.
    for sub in SUBSIDIARIES:
        arts, facts = [], []
        for d in BRANCH_DOMAINS + VERSIONED:
            _, _, a, f = build(d, sub, f"công ty {sub}", f"sổ tay của {sub}", f"{d}:{sub}", filler=(4, 6))
            name = DOMAINS[d][0]
            arts += [(f"{name}: {h}", x) for h, x in a[1:-1]]
            facts += [dict(x, clause=f"{name}: {x['clause']}") for x in f]
        docs.append(dict(key=f"handbook:{sub}", title=f"Sổ tay nhân viên – {sub}", dept="hr", articles=arts, facts=facts,
                         intro=f"Sổ tay tổng hợp các quy định áp dụng tại {sub}, công ty con của {COMPANY}."))

    rng = random.Random(42)
    rng.shuffle(docs)
    # Bản sao: cùng nội dung, khác định dạng/tiêu đề, thêm một câu.
    originals = [d for d in docs if d["key"].count(":") == 1 and not d["key"].startswith("handbook")][:4]
    for o in originals:
        copy = dict(o, key=o["key"] + ":copy", title=o["title"] + " (bản lưu)", facts=[],
                    articles=o["articles"][:-1] + [(o["articles"][-1][0], o["articles"][-1][1] + " Bản lưu tại văn phòng.")])
        docs.append(copy)
        truth["duplicates"].append({"left": o["title"], "right": copy["title"]})

    formats = ["docx", "md", "pdf"]
    manifest, questions = [], []
    for n, d in enumerate(docs):
        fmt = "pdf" if d["key"].startswith("handbook") else formats[n % 3]
        if d["key"].endswith(":copy"):
            original_fmt = next(m["format"] for m in manifest if m["title"] == d["title"].replace(" (bản lưu)", ""))
            fmt = "md" if original_fmt != "md" else "docx"
        wave = 1 if n < 15 else 2 if n < 35 else 3
        name = slug(d["title"])[:80]
        if fmt == "md":
            (OUT / f"{name}.md").write_text(to_markdown(d["title"], d["articles"], d["intro"]), encoding="utf-8")
        else:
            to_docx(OUT / f"{name}.docx", d["title"], d["articles"], d["intro"])  # pdf: Word chuyển sau
        manifest.append(dict(file=f"{name}.{fmt}", title=d["title"], department=d["dept"], wave=wave, format=fmt,
                             articles=len(d["articles"])))
        # 2 câu hỏi mỗi tài liệu (sổ tay: 6), ưu tiên trộn loại câu hỏi.
        k = 6 if d["key"].startswith("handbook") else 2
        for f in random.Random(d["key"]).sample(d["facts"], min(k, len(d["facts"]))):
            questions.append(dict(question=f["question"], expectedSources=[d["title"]], expectedClause=f["clause"],
                                  expectedText=[f["stated"]], type=f["type"], wave=wave))
    # Thêm mọi sự kiện thay đổi giữa 2024/2025 làm câu hỏi "version".
    for c in truth["conflicts"]:
        year_doc = next(d for d in docs if d["title"] == c["right"])
        f = next(f for f in year_doc["facts"] if f["clause"] == c["clause"])
        questions.append(dict(question=f["question"], expectedSources=[c["right"]], expectedClause=f["clause"],
                              expectedText=[f["stated"]], type="version", wave=next(m["wave"] for m in manifest if m["title"] == c["right"])))

    (OUT / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    (ROOT / "eval" / "questions-bench.json").write_text(json.dumps(questions, ensure_ascii=False, indent=1), encoding="utf-8")
    (ROOT / "eval" / "bench-truth.json").write_text(json.dumps(truth, ensure_ascii=False, indent=1), encoding="utf-8")
    by_fmt = {f: sum(1 for m in manifest if m["format"] == f) for f in formats}
    print(f"{len(manifest)} tài liệu {by_fmt}, {sum(m['articles'] for m in manifest)} Điều, "
          f"{len(questions)} câu hỏi, {len(truth['conflicts'])} mâu thuẫn, {len(truth['duplicates'])} bản trùng")


if __name__ == "__main__":
    sys.exit(main())
