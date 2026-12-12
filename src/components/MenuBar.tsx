import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";

export type MenuItem =
  | { kind: "separator" }
  | { kind: "item"; label: string; onSelect: () => void; shortcut?: string; disabled?: boolean; checked?: boolean };

export type MenuDefinition = { label: string; items: MenuItem[] };

/**
 * Top-level application menu.
 *
 * Replaces the scattered toolbar buttons for project-level actions. Only one
 * menu is open at a time; clicking outside or pressing Escape closes it, and
 * hovering a sibling while open switches to it, which is the behaviour people
 * expect from desktop menus.
 */
export function MenuBar({ menus }: { menus: MenuDefinition[] }) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (openIndex === null) return;
    function onPointerDown(event: PointerEvent): void {
      if (!root.current?.contains(event.target as Node)) setOpenIndex(null);
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") setOpenIndex(null);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openIndex]);

  return (
    <nav className="menu-bar" aria-label="主菜单" ref={root}>
      {menus.map((menu, index) => (
        <div className="menu-root" key={menu.label}>
          <button
            type="button"
            className={`menu-trigger ${openIndex === index ? "is-open" : ""}`}
            aria-haspopup="true"
            aria-expanded={openIndex === index}
            onClick={() => setOpenIndex(openIndex === index ? null : index)}
            onPointerEnter={() => { if (openIndex !== null) setOpenIndex(index); }}
          >
            {menu.label}
            <ChevronDown size={12} />
          </button>
          {openIndex === index && (
            <div className="menu-popup" role="menu">
              {menu.items.map((item, itemIndex) => item.kind === "separator" ? (
                <div className="menu-separator" key={`sep-${itemIndex}`} role="separator" />
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  key={item.label}
                  className="menu-item"
                  disabled={item.disabled}
                  aria-checked={item.checked}
                  onClick={() => { setOpenIndex(null); item.onSelect(); }}
                >
                  <span className="menu-item-label">
                    {item.checked !== undefined && <span className="menu-check">{item.checked ? "✓" : ""}</span>}
                    {item.label}
                  </span>
                  {item.shortcut && <span className="menu-shortcut">{item.shortcut}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </nav>
  );
}
