import { translateText } from "@/shared/i18n/tr";

const HOST_ATTRS = ["placeholder", "title", "aria-label", "alt", "label", "aria-description", "aria-roledescription"] as const;
const COMPONENT_ATTRS = ["label", "title", "placeholder", "aria-label"] as const;

function child(value: unknown): unknown {
  if (typeof value === "string") return translateText(value);
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => { const out = child(item); if (out !== item) changed = true; return out; });
    return changed ? next : value;
  }
  return value;
}

/** Translate rendered Chinese text (children everywhere, text attributes on DOM & UI components). */
export function localizeProps<P>(type: unknown, props: P): P {
  if (!props || typeof props !== "object") return props;
  const source = props as Record<string, unknown>;
  let out: Record<string, unknown> | null = null;
  if ("children" in source) {
    const next = child(source.children);
    if (next !== source.children) { out = { ...source }; out.children = next; }
  }
  const attrs = typeof type === "string" ? HOST_ATTRS : COMPONENT_ATTRS;
  for (const name of attrs) {
    const value = source[name];
    if (typeof value === "string") {
      const next = translateText(value);
      if (next !== value) { out ??= { ...source }; out[name] = next; }
    }
  }
  return (out ?? props) as P;
}
