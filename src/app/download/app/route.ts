export function GET() {
  return new Response(null, {
    status: 307,
    headers: { Location: "/download", "Cache-Control": "no-store" },
  });
}

export const HEAD = GET;
