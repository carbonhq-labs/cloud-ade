/// Emails already sent link here. The page offers Intel Macs their last version, and no
/// browser says reliably which kind of Mac it runs on.
export async function GET(request: Request) {
  return new Response(null, { status: 307, headers: { Location: new URL("/download", request.url).href, "Cache-Control": "no-store" } });
}
