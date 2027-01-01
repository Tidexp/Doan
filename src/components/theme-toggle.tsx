"use client";

import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";

/** The script in the page head applies the stored theme; this only switches it. */
export function useTheme() {
  const [dark, setDark] = useState(false);
  useEffect(() => setDark(document.documentElement.dataset.theme === "dark"), []);
  const toggle = () => {
    const theme = dark ? "light" : "dark";
    setDark(!dark);
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("theme", theme);
  };
  return { label: dark ? "Chuyển sang nền sáng" : "Chuyển sang nền tối", Icon: dark ? Sun : Moon, toggle };
}

export function ThemeToggle() {
  const { label, Icon, toggle } = useTheme();
  return (
    <button type="button" onClick={toggle} className="btn-ghost">
      <Icon size={17} /> {label}
    </button>
  );
}
