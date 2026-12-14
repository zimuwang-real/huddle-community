import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { supabaseServer } from "@/lib/supabase/server";
import { TEST_COOKIE, testMode } from "@/lib/testmode";

export async function POST() {
  if (testMode()) {
    (await cookies()).delete(TEST_COOKIE);
  } else {
    const supabase = await supabaseServer();
    await supabase.auth.signOut();
  }
  return NextResponse.redirect(`${env.siteUrl}/`, { status: 303 });
}
