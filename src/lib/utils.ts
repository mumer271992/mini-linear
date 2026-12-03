import { clsx, type ClassValue } from "clsx";

// clsx handles conditional/array/object class inputs, but doesn't dedupe
// conflicting Tailwind utilities — the last matching utility in the output
// wins only if it also comes later in the generated stylesheet.
export function cn(...inputs: ClassValue[]) {
  return clsx(inputs);
}

// Narrows to `string` at the type level (not just a runtime check) -- a
// plain `if (!x) throw` on a module-scope `const` doesn't carry through into
// functions declared later in the file, since TS can't narrow across a
// closure boundary, so they would still see `string | undefined`.
// Server-side only in practice: in the browser, non-NEXT_PUBLIC_ vars are
// undefined, so calling this there would always throw.
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} environment variable is not set`);
  }
  return value;
}
