try {
  if (localStorage.getItem('fintrack-theme') === 'dark') {
    document.documentElement.dataset.theme = 'dark';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#090b0e');
  }
} catch (e) { /* Storage may be unavailable. */ }
