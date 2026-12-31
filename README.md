# Blood Browser API

Dịch vụ HTTP nhận một URL công khai và trả về nội dung trang dưới dạng JSON. Bạn có thể lấy bài viết ở dạng Markdown hoặc văn bản thuần, đọc HTML sau khi chạy JavaScript, lấy liên kết, bảng, metadata hoặc trích từng trường bằng CSS selector.

[server.mjs](server.mjs) chạy trên Node.js 22 và gọi Blood Browser CLI 0.1.14 hoặc tiến trình Python cho từng yêu cầu. Dịch vụ không giữ phiên đăng nhập giữa các lần gọi. API chỉ cung cấp hai endpoint `GET /health` và `POST /scrape`.

> **Trước khi đưa lên production** — [compose.yaml](compose.yaml) mở cổng `8787` trên mọi địa chỉ IPv4 của máy chủ. API bắt buộc token nhưng chưa có TLS hay giới hạn tần suất theo người gọi. Không gửi token qua HTTP ngoài máy cục bộ. Nếu reverse proxy chạy trên cùng máy chủ, đổi ánh xạ cổng thành `127.0.0.1:8787:8080` trước khi khởi động. Cấu hình HTTPS và giới hạn tần suất tại proxy. Chỉ cho phép nguồn tin cậy kết nối trực tiếp đến API.

## Chạy bằng Docker Compose

Dùng máy Linux x86_64 hỗ trợ AVX2, có Docker và Docker Compose. Chạy từ thư mục gốc của repo. ### Cấu hình token bắt buộc

Cả `GET /health` và `POST /scrape` yêu cầu token dùng chung. Gửi `Authorization: Bearer <token>` hoặc `X-API-Token: <token>`. Chỉ dùng một trong hai cách. Nếu có cả hai, API ưu tiên Bearer. Thiếu hoặc sai token trả HTTP 401 trước khi xử lý nội dung yêu cầu.

Compose đọc `API_TOKEN` từ môi trường hoặc tệp `.env` ở thư mục gốc. API từ chối khởi động khi token thiếu hoặc không hợp lệ. Token phải dài 32–256 ký tự, chỉ gồm chữ cái ASCII, chữ số và các ký tự `.`, `_`, `~`, `-`.

Nếu chưa có `.env`, chạy một lần để tạo token ngẫu nhiên 32 byte. Lệnh này không ghi đè tệp có sẵn.

```sh
python3 -c "import os,secrets,pathlib; os.umask(0o077); pathlib.Path('.env').open('x').write('API_TOKEN='+secrets.token_hex(32)+'\n')"
```

Nếu đã có `.env`, giữ nguyên token hiện tại hoặc bổ sung dòng `API_TOKEN=<token>` nếu thiếu. Giữ kín tệp này và dùng token riêng cho từng môi trường. Để chạy các ví dụ curl, nạp biến vào shell từ tệp cục bộ đáng tin cậy.

```sh
. ./.env
```

### Khởi động

Khi đổi token, cập nhật cả client và tạo lại container bằng lệnh bên dưới. Dùng lại lệnh sau để build và cập nhật container khi thay đổi mã nguồn.

```sh
docker compose up --build -d
```

Kiểm tra trạng thái container và API.

```sh
docker compose ps
curl -i -H "Authorization: Bearer $API_TOKEN" http://127.0.0.1:8787/health
```

```json
{"ok":true,"active":0,"formats":["markdown","text","html","links","metadata","tables","extract"]}
```

`active` là số yêu cầu scrape đang xử lý trong tiến trình hiện tại. Healthcheck chỉ kiểm tra HTTP của API. Để kiểm tra cả trình duyệt, kết nối ra ngoài và bộ lọc, gọi thử `POST /scrape`.

## Lấy nội dung

Gửi JSON với header `Content-Type: application/json`. Ví dụ sau lấy nội dung chính ở dạng Markdown.

```sh
curl -i http://127.0.0.1:8787/scrape \
  -H "Authorization: Bearer $API_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com"}'
```

Để trích dữ liệu có cấu trúc, dùng `waitFor` để chờ phần tử xuất hiện và `spec` để đặt tên các trường. Ví dụ này lấy nhãn của liên kết đầu tiên và danh sách nhãn của tất cả liên kết.

```sh
curl -sS http://127.0.0.1:8787/scrape \
  -H "Authorization: Bearer $API_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com","format":"extract","waitFor":"a","spec":{"first":"a","links":{"selector":"a","all":true}}}'
```

```json
{"format":"extract","data":{"first":"Learn more","links":["Learn more"]}}
```

### Tham số của POST /scrape

| Trường | Kiểu | Quy tắc |
| --- | --- | --- |
| `url` | Chuỗi | Bắt buộc. URL HTTP(S) công khai, không chứa tên đăng nhập hoặc mật khẩu. |
| `format` | Chuỗi | Mặc định là `markdown`. Bài Wikipedia đủ điều kiện mặc định dùng `text`. |
| `clean` | Boolean | Mặc định là `true`. Chỉ áp dụng cho `markdown` và `text`. Đặt `false` để lấy trực tiếp kết quả từ CLI. |
| `waitFor` | Chuỗi | CSS selector cần chờ trước khi đọc trang. Khi có trường này, API luôn dùng trình duyệt. |
| `spec` | Object | Bắt buộc và phải có ít nhất một trường khi dùng `extract`. Mỗi giá trị là selector hoặc đối tượng như `{"selector":".author","all":true}`. |
| `timeoutMs` | Số nguyên | Từ 1000 đến 60000, mặc định 20000. Bước lọc HTML có thêm tối đa 10 giây. |

### Kết quả khi thành công

HTTP 200 trả về `format` và `data`. Các trường `images` và `warning` chỉ xuất hiện trong những trường hợp mô tả bên dưới.

| `format` | Nội dung của `data` |
| --- | --- |
| `markdown` | Chuỗi Markdown. Khi lọc bài viết, liên kết và ảnh được giữ trong nội dung nếu nhận diện được. |
| `text` | Văn bản thuần. Với `clean: true`, phản hồi có thêm mảng URL `images`, có thể rỗng. |
| `html` | Chuỗi HTML sau khi trình duyệt xử lý trang. |
| `links` | Danh sách liên kết do CLI trích xuất. |
| `metadata` | Metadata của tài liệu. |
| `tables` | Dữ liệu các bảng trên trang. |
| `extract` | Đối tượng JSON có tên trường theo `spec`. |

### Bộ lọc bài viết

Với `clean: true` và định dạng `markdown` hoặc `text`, trình duyệt xuất HTML cho [clean.py](clean.py). Bộ lọc ưu tiên vùng `articleBody`, sau đó đến thẻ `article` duy nhất, `main` hoặc toàn trang. Trafilatura 2.4.0 trích nội dung chính, giữ bảng và bỏ bình luận. Trang danh sách có thể mất một số mục. Khi cần đọc toàn trang hoặc gặp lỗi 422, thử `"clean":false`.

Ở chế độ Markdown có lọc, trình duyệt chặn tải tài nguyên ảnh. Bộ lọc đọc URL từ HTML, bao gồm một số thuộc tính tải chậm và `srcset`. Ảnh chỉ xuất hiện sau khi cuộn có thể bị bỏ sót. Một số ảnh trong vùng bài viết có thể được thêm vào cuối Markdown.

### Bài viết Wikipedia

```sh
curl -sS http://127.0.0.1:8787/scrape \
  -H "Authorization: Bearer $API_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://vi.wikipedia.org/wiki/Tự_Long"}'
```

[wiki.py](wiki.py) xử lý URL dạng `<ngôn-ngữ>.wikipedia.org/wiki/...` và bản di động `<ngôn-ngữ>.m.wikipedia.org` khi bật `clean`, không có `waitFor`, không dùng cổng khác mặc định và không có tham số `action`, `oldid`, `diff`, `curid` hoặc `redirect`. Các tên miền con `www`, `api`, `meta` và `test` bị loại khỏi nhánh này.

- Mặc định, `text` lấy văn bản từ `page.text` của Wikipedia-API và URL ảnh từ HTML bài viết. Với `markdown`, Markdownify chuyển HTML bài viết sang Markdown. Các định dạng khác đi thẳng qua CLI.
- Nếu đã lấy được văn bản nhưng không đọc được HTML, API có thể trả HTTP 200 kèm `"warning":"Wikipedia HTML unavailable"`. **Khi đó `data` là văn bản thuần kể cả khi `format` vẫn là `markdown`.** Với `text`, `images` là mảng rỗng.
- Bài không tồn tại trả 404. Nếu tiến trình Python trả về lỗi nguồn hoặc dữ liệu rỗng và vẫn còn thời gian, API thử lại bằng trình duyệt với thời gian còn lại của `timeoutMs`.

Có thể đặt biến môi trường `WIKIPEDIA_USER_AGENT` trong container để nhận diện ứng dụng khi gọi Wikipedia. Giá trị mặc định là `BloodBrowser/1.0 (Wikipedia article reader)`.

## Giới hạn và xử lý lỗi

Mỗi tiến trình Node.js xử lý tối đa **3 yêu cầu scrape đồng thời**. Yêu cầu vượt giới hạn bị từ chối ngay. Khi cấu hình timeout cho client hoặc proxy, hãy tính thêm thời gian lọc và khoảng đệm 1,5 giây để dừng trình duyệt.

Lỗi do API trả về có dạng `{"error":"Busy, retry later"}`. Mã HTTP mô tả kết quả xử lý của dịch vụ, không nhất thiết trùng với mã HTTP của trang đích.

| HTTP | Nguyên nhân hoặc cách xử lý |
| --- | --- |
| 400 | JSON, URL, tham số hoặc tùy chọn CLI không hợp lệ. |
| 401 | Thiếu hoặc sai token. Kiểm tra header xác thực và token đang cấu hình trên server. |
| 403 | Chính sách mạng của trình duyệt chặn URL. |
| 404 | Sai đường dẫn, sai phương thức hoặc bài Wikipedia không tồn tại. |
| 413 | Body yêu cầu vượt 32 KiB. |
| 415 | Cần gửi `Content-Type: application/json`. |
| 422 | Bộ lọc không tìm thấy nội dung chính. Thử `clean: false` hoặc `extract`. |
| 429 | Đã đủ 3 yêu cầu đồng thời. Giảm số lượt gọi song song và tăng dần thời gian chờ trước khi thử lại. |
| 502 | Tải trang hoặc trích xuất thất bại, đầu ra tiến trình vượt 5 MiB hoặc phản hồi JSON sau khi escape thêm một lần vượt 5 MiB. |
| 504 | Hết thời gian xử lý hoặc không tìm thấy phần tử cần chờ. |

## Vận hành

**Docker Compose.** Container chạy bằng user `node`, hệ thống tệp chỉ đọc, `/tmp` dùng tmpfs 128 MiB, giới hạn bộ nhớ 1 GiB và 128 PID. Compose bỏ toàn bộ Linux capabilities và bật `no-new-privileges`. CLI luôn nhận `--block-private-networks`. Khi triển khai, giới hạn cả kết nối đi ở tầng mạng vì dịch vụ tải URL do người gọi cung cấp và nhánh Wikipedia dùng HTTP client riêng.

**AWS Lambda.** [template.yaml](template.yaml) là mẫu AWS SAM dùng target `lambda` trong [Dockerfile](Dockerfile), kiến trúc x86_64, bộ nhớ 2048 MB và timeout 90 giây. Khi triển khai, cung cấp tham số bắt buộc `ApiToken` qua cấu hình bí mật của hệ thống triển khai. SAM truyền giá trị này vào biến `API_TOKEN`. Lambda Web Adapter kiểm tra kết nối TCP tới cổng `8080`. Function URL dùng `AWS_IAM`, nên client phải gửi token trong `X-API-Token` và ký yêu cầu bằng AWS SigV4 để dành header `Authorization` cho IAM. URL sau triển khai nằm trong output `Endpoint`. Các ví dụ curl ở trên dành cho Compose.

**Tra cứu log.** Lấy giá trị header phản hồi `X-Request-ID` bằng `curl -i` và tìm `requestId` tương ứng trong log JSON. Log ứng dụng ghi giờ máy chủ theo `Asia/Ho_Chi_Minh`, ngày dạng `DD/MM/YYYY`, bước xử lý, thời gian đã chạy (`durationMs`) và trạng thái kết thúc. Ứng dụng không ghi URL đích hay nội dung trang vào log này.

```sh
docker compose logs --tail=100 api
```

**Kiểm thử bộ lọc.** Chạy [test_clean.py](test_clean.py) trong container đang hoạt động để kiểm tra văn bản tiếng Việt, liên kết, ảnh và việc loại bỏ nội dung thừa. Khi các kiểm tra đều đạt, chương trình in `OK`.

```sh
docker compose exec -T api /opt/clean/bin/python - < test_clean.py
```
