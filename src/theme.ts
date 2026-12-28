// Light or dark by choice; without one the app follows the system. The colours in App.css are all light-dark().
export type Theme = "system" | "light" | "dark";

export const savedTheme = (): Theme => {
  const t = localStorage.getItem("theme");
  return t === "light" || t === "dark" ? t : "system";
};

export function setTheme(theme: Theme) {
  localStorage.setItem("theme", theme);
  document.documentElement.style.colorScheme = theme === "system" ? "" : theme;
}
