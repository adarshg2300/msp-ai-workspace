export function okJson<T>(data: T, status = 200): Response {
  return Response.json(
    {
      ok: true,
      timestamp: new Date().toISOString(),
      data,
    },
    {
      status,
      headers: {
        'Cache-Control': 'no-store',
      },
    }
  );
}

export function errorJson(
  code: string,
  message: string,
  status = 400,
  details?: unknown
): Response {
  return Response.json(
    {
      ok: false,
      timestamp: new Date().toISOString(),
      error: {
        code,
        message,
        ...(details !== undefined ? { details } : {}),
      },
    },
    {
      status,
      headers: {
        'Cache-Control': 'no-store',
      },
    }
  );
}
