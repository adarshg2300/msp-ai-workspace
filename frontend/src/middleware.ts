import { NextResponse, type NextRequest } from 'next/server';

const NORMALIZABLE_ROUTES = new Set([
  '/login',
  '/dashboard',
  '/workflow',
  '/projects',
  '/tasks',
  '/agents',
  '/approvals',
  '/integrations',
  '/guide',
  '/audit',
  '/api-docs',
]);

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Skip Next.js internals, static files, and API routes
  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/api') ||
    pathname.includes('.')
  ) {
    return NextResponse.next();
  }

  // Redirect legacy removed routes cleanly at the edge
  if (pathname === '/settings' || pathname === '/analytics') {
    const url = request.nextUrl.clone();
    url.pathname = '/dashboard';
    return NextResponse.redirect(url);
  }

  // Normalize accidental trailing whitespace / uppercase / plural typos (e.g. /workflow%20 -> /workflow)
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    decoded = pathname;
  }

  const trimmed = decoded.trim().replace(/\/+$/, '').toLowerCase();
  if (trimmed && trimmed !== pathname) {
    if (NORMALIZABLE_ROUTES.has(trimmed)) {
      const url = request.nextUrl.clone();
      url.pathname = trimmed;
      return NextResponse.redirect(url);
    }
    if (trimmed.endsWith('s') && NORMALIZABLE_ROUTES.has(trimmed.slice(0, -1))) {
      const url = request.nextUrl.clone();
      url.pathname = trimmed.slice(0, -1);
      return NextResponse.redirect(url);
    }
  }

  const response = NextResponse.next();
  response.headers.set('X-MSP-Architecture', 'next-app-router');
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
