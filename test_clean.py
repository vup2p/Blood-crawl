from clean import article, clean

url = "https://example.com/news"
html = """
<html><body>
<nav><img src="/logo.png"><a href="/">Trang chủ</a> | Đăng nhập</nav>
<main><article><h1>Vườn cây trong thành phố</h1>
<p>Người dân cùng chăm sóc vườn cây bên bờ sông vào sáng chủ nhật hàng tuần.
Các gia đình có thể đăng ký nhận cây giống theo <a href="/guide">hướng dẫn</a> của nhóm.</p>
<figure><img src="/garden.jpg" alt="Vườn cây"></figure>
<p>Tình nguyện viên chuẩn bị dụng cụ làm vườn và hướng dẫn trẻ em tưới cây.
Sau buổi trồng cây, mọi người cùng nhau thu gom rác dọc theo lối đi bộ.</p>
</article></main>
<section id="comments"><p>Bình luận thử nghiệm</p></section>
<footer>Bản quyền trang tin</footer>
</body></html>
"""
for fmt in ("markdown", "text"):
    result = clean(html, url, fmt)
    assert "Người dân" in result and "tưới cây" in result, result
    for noise in ("Đăng nhập", "Bản quyền", "Bình luận"):
        assert noise not in result, result
    assert ("[hướng dẫn](https://example.com/guide)" in result) == (fmt == "markdown"), result
    assert "logo.png" not in result
    if fmt == "markdown":
        image = "![Vườn cây](https://example.com/garden.jpg)"
        assert image in result, result
        assert result.index("Người dân") < result.index(image) < result.index("tưới cây"), result
    else:
        assert "garden.jpg" not in result
    assert not clean("<html><body></body></html>", url, fmt)
    lazy = html.replace('src="/garden.jpg"', 'data-src="/garden.jpg" src="data:image/png;base64,AA"')
    lazy = lazy.replace("</article>", """
    <picture><source srcset="//cdn.example.org/a.webp 300w, //cdn.example.org/b.webp 900w">
    <img src="/placeholder.png"></picture>
    <img src="/garden.jpg"><img src="/pixel.png" width="1">
    <aside><img src="/advert.jpg"></aside></article>""")
    output = article(lazy, url, fmt)
    assert output["images"] == ["https://example.com/garden.jpg", "https://cdn.example.org/b.webp"], output
    assert all((src in output["data"]) == (fmt == "markdown") for src in output["images"])
print("OK")
