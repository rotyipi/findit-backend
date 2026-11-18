document.addEventListener("DOMContentLoaded", () => {
  const currentUser = typeof getAuthUser === "function" ? getAuthUser() : null;

  if (currentUser) {
    const headerNav = document.getElementById("headerNav");
    const heroButtons = document.getElementById("heroButtons");

    if (headerNav) {
      headerNav.innerHTML = `
        <a href="mypage.html" class="btn-header-register">マイページ</a>
      `;
    }

    if (heroButtons) {
      heroButtons.innerHTML = `
        <a href="mypage.html" class="btn-primary">マイページへ移動</a>
      `;
    }
  }
});