import { useState } from "react";

export function ListField({ label, values = [], onChange, lines = false }: {
  label: string;
  values?: string[];
  onChange: (values: string[]) => void;
  lines?: boolean;
}) {
  const [text, setText] = useState(() => values.join(lines ? "\n" : ", "));
  const update = (value: string) => {
    setText(value);
    onChange([...new Set(value.split(lines ? "\n" : ",").map(item => item.trim()).filter(Boolean))]);
  };
  return <label>
    {label}
    {lines
      ? <textarea rows={3} value={text} onChange={event => update(event.target.value)} />
      : <input value={text} onChange={event => update(event.target.value)} />}
    <small>{lines ? "One per line" : "Separate with commas"}</small>
  </label>;
}

export const roleLabel = (family: string) => family === "ai-engineer" ? "AI engineering" :
  family.replaceAll("-", " ").replace(/^./, first => first.toUpperCase());
