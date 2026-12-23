import { NextResponse, type NextRequest } from "next/server"

import { photoEditorHtml } from "@/lib/admin-apps/photo-editor-html"
import { createClient } from "@/lib/supabase/server"

export const dynamic = "force-dynamic"

// Route handlers skip the admin layout, so the admin check is repeated here.
export async function GET(request: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const { data: profile } = user
    ? await supabase.from("profiles").select("role").eq("id", user.id).single()
    : { data: null }

  if (profile?.role !== "admin") {
    return NextResponse.redirect(new URL("/admin/login", request.url))
  }

  return new NextResponse(photoEditorHtml, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  })
}
