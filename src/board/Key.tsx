// The cozy 3D keycap used across the board: a soft top face, a coloured side
// with an ink edge, and a real press. Shared by the dock, the ask box and the
// chat bubble that opens on a clicked part.

/** A chunky 3D keycap: a soft top face, a coloured side with an ink edge, and
 *  a real press. `on` keeps it pressed in (a toggle that's on). */
export function Key({
  children,
  title,
  onClick,
  disabled,
  on,
  round,
  big,
  small,
  tone,
  submit,
  className = "",
}: {
  children: React.ReactNode;
  title: string;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  on?: boolean;
  round?: boolean;
  big?: boolean;
  small?: boolean;
  tone?: "sky" | "lilac" | "butter" | "peach";
  submit?: boolean;
  className?: string;
}) {
  const cls = ["key", round && "round", big && "big", small && "small", tone && `tone-${tone}`, on && "on", className].filter(Boolean).join(" ");
  return (
    <button type={submit ? "submit" : "button"} className={cls} title={title} aria-label={round ? title : undefined} aria-pressed={on === undefined ? undefined : on} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}
