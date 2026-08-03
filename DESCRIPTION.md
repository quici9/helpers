## Tổng quan ý tưởng 

### **Vấn đề hiện tại:**
- Tôi có **tài khoản Netflix chia sẻ** cho một nhóm người
- Thỉnh thoảng Netflix **đăng xuất một số thiết bị** (do vấn đề bảo mật hoặc đăng nhập từ vị trí lạ)
- Khi bị đăng xuất, người dùng cần **mã xác thực** để đăng nhập lại
- Netflix gửi mã này về **Gmail cá nhân của bạn**
- **Bạn thường bận**, không thể check mail kịp thời để gửi mã cho họ
- → Gây **mất thời gian** cho cả hai bên

### **Giải pháp bạn mong muốn:**
Tạo một **bot Telegram tự động** để:
1. **Tự động theo dõi** email Gmail của bạn
2. Khi phát hiện email từ Netflix chứa mã xác thực
3. **Tự động trích xuất mã** 
4. **Gửi mã vào group Telegram** mà cả nhóm đều tham gia
5. → Mọi người tự lấy mã khi cần, **không phụ thuộc vào bạn**

### **Mục tiêu:**
- ✅ Tự động hóa hoàn toàn
- ✅ Không cần bạn can thiệp thủ công
- ✅ Mọi người trong nhóm đều truy cập được mã
- ✅ Tiết kiệm thời gian cho mọi người

### **Các yếu tố kỹ thuật chính:**
1. **Gmail monitoring** - Theo dõi email mới
2. **Code extraction** - Trích xuất mã số từ nội dung email
3. **Telegram integration** - Gửi thông báo tự động
4. **Automation** - Chạy 24/7 không cần can thiệp

