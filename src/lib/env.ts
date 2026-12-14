import { testMode } from "./testmode";

// Server-side configuration. Read lazily so tests and builds can set values late.
function read(name: string, required = true): string {
  const v = process.env[name];
  if (required && !v) throw new Error(`Missing environment variable ${name}`);
  return v ?? "";
}

export const env = {
  get siteUrl() { return read("SITE_URL").replace(/\/$/, ""); },
  get supabaseUrl() { return read("NEXT_PUBLIC_SUPABASE_URL").replace(/\/$/, ""); },
  get supabaseAnonKey() { return read("NEXT_PUBLIC_SUPABASE_ANON_KEY"); },
  get databaseUrl() { return read("DATABASE_URL"); },
  get mcpRequiredAudience() { return read("MCP_REQUIRED_AUDIENCE", false) || undefined; },
  /** Local development only: act as this user without Google sign-in. */
  get devUserId() {
    return process.env.NODE_ENV === "production" ? undefined : read("HUDDLE_DEV_USER_ID", false) || undefined;
  },
  /** Public Google client ID; when set, big files can go to the person's Google Drive (M1-13). */
  get googleClientId() { return read("NEXT_PUBLIC_GOOGLE_CLIENT_ID", false) || (testMode() ? "fake-google-client" : undefined); },
  /** Test mode only: the fake Google that stands in for Google's sign-in script and Drive. */
  get fakeGoogleBase() { return testMode() ? `${this.siteUrl}/fake-google` : undefined; },
  get connectorUrl() { return `${this.siteUrl}/mcp`; },
};
