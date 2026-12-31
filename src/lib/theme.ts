/** Script for the page head. "night" was a second dark theme, still stored in some browsers. */
export const APPLY_THEME = `try{if(/dark|night/.test(localStorage.getItem("theme")))document.documentElement.dataset.theme="dark"}catch(e){}`;
