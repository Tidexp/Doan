"use client";

import { useEffect, useState } from "react";
import { Moon, Sun, Monitor } from "lucide-react";

type Theme = "light" | "dark" | "night";

const options: { id: Theme; label: string; icon: typeof Sun }[] = [
  { id: "light", label: "Giấy", icon: Sun },
  { id: "dark", label: "Mực", icon: Monitor },
  { id: "night", label: "Đêm", icon: Moon },
];

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("light");
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    const stored = localStorage.getItem("theme") as Theme | null;
    if (stored) {
      setTheme(stored);
      document.documentElement.setAttribute("data-theme", stored);
    }
  }, []);

  const switchTheme = (newTheme: Theme) => {
    setTheme(newTheme);
    localStorage.setItem("theme", newTheme);
    document.documentElement.setAttribute("data-theme", newTheme);
  };

  if (!mounted) return null;

  return (
    <div className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1">
      {options.map((option) => {
        const Icon = option.icon;
        return (
          <button
            key={option.id}
            type="button"
            onClick={() => switchTheme(option.id)}
            className={`rounded-md p-2 transition-colors ${
              theme === option.id
                ? "bg-(--accent) text-(--accent-fg)"
                : "text-[var(--text-secondary)] hover:bg-[var(--surface-elevated)]"
            }`}
            title={option.label}
            aria-label={option.label}
          >
            <Icon size={16} />
          </button>
        );
      })}
    </div>
  );
}
