import { cookies } from "next/headers";
import { LANGUAGE_COOKIE, textFor } from "./language";

export async function getText() {
  // Sharing a project URL never changes another teammate's interface language.
  return textFor((await cookies()).get(LANGUAGE_COOKIE)?.value === "zh");
}
