import { describe, expect, it, vi } from "vitest";

// What Supabase's getClaims returns for the current request's sign-in cookie.
const state: { claims: Record<string, unknown> | null; calls: number } = { claims: null, calls: 0 };
vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({ auth: { getClaims: async () => { state.calls++; return { data: state.claims ? { claims: state.claims } : null }; } } }),
}));

import { getHuman } from "@/lib/human";

describe("the signed-in person, from the verified sign-in token", () => {
  it("reads id, email, name and picture from the token's claims", async () => {
    state.claims = {
      sub: "6f1c1d1e-0000-4000-8000-000000000001", role: "authenticated", email: "ana@example.edu",
      user_metadata: { full_name: "Ana Lee", avatar_url: "https://example.com/a.png" },
    };
    expect(await getHuman()).toEqual({
      actor: { userId: "6f1c1d1e-0000-4000-8000-000000000001", via: "human" },
      email: "ana@example.edu", name: "Ana Lee", avatarUrl: "https://example.com/a.png",
    });
  });

  it("falls back to the email for the name", async () => {
    state.claims = { sub: "6f1c1d1e-0000-4000-8000-000000000002", role: "authenticated", email: "ben@example.edu" };
    expect((await getHuman())?.name).toBe("ben@example.edu");
  });

  it("treats no token, or a token that isn't a signed-in person's, as signed out", async () => {
    state.claims = null;
    expect(await getHuman()).toBeNull();
    state.claims = { sub: "6f1c1d1e-0000-4000-8000-000000000003", role: "anon" };
    expect(await getHuman()).toBeNull();
  });
});
