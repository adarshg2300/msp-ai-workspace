'use client';

import Link from 'next/link';
import Script from 'next/script';
import { useCallback, useEffect, useRef, useState } from 'react';

declare global {
  interface Window {
    SwaggerUIBundle?: (config: Record<string, unknown>) => unknown;
    SwaggerUIStandalonePreset?: unknown;
  }
}

export default function ApiDocsPage() {
  const initializedRef = useRef(false);
  const [bundleLoaded, setBundleLoaded] = useState(false);
  const [presetLoaded, setPresetLoaded] = useState(false);

  const initSwagger = useCallback(() => {
    if (initializedRef.current) return;
    if (!window.SwaggerUIBundle) return;

    initializedRef.current = true;
    window.SwaggerUIBundle({
      url: '/api/openapi',
      dom_id: '#swagger-ui',
      deepLinking: true,
      persistAuthorization: true,
      displayRequestDuration: true,
      docExpansion: 'list',
      defaultModelsExpandDepth: 1,
      defaultModelExpandDepth: 2,
      showCommonExtensions: true,
      filter: true,
      tryItOutEnabled: true,
      presets: [
        (window.SwaggerUIBundle as unknown as { presets: { apis: unknown } }).presets?.apis,
        window.SwaggerUIStandalonePreset,
      ].filter(Boolean),
      layout: 'BaseLayout',
    });
  }, []);

  useEffect(() => {
    if ((bundleLoaded && presetLoaded) || (window.SwaggerUIBundle && window.SwaggerUIStandalonePreset)) {
      initSwagger();
    }
  }, [bundleLoaded, presetLoaded, initSwagger]);

  return (
    <div className="min-h-screen bg-white text-slate-900">
      {/* Swagger UI CSS from unpkg CDN */}
      <link
        rel="stylesheet"
        href="https://unpkg.com/swagger-ui-dist@5.17.14/swagger-ui.css"
      />

      <header className="sticky top-0 z-20 border-b border-slate-200 bg-slate-950 text-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div>
            <h1 className="text-base font-semibold tracking-tight">
              MSP AI WORKSPACE — Swagger / OpenAPI 3.0.3
            </h1>
            <p className="text-xs text-slate-400">
              Interactive API Explorer • Click &ldquo;Authorize&rdquo; to set x-api-key (local dev: msp-local-dev-api-key)
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <a
              href="/api/openapi"
              target="_blank"
              rel="noreferrer"
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 font-medium text-slate-200 hover:bg-slate-800"
            >
              OpenAPI JSON
            </a>
            <a
              href="/api/openapi"
              download="msp-openapi.json"
              className="rounded-md bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-500"
            >
              Download Spec
            </a>
            <Link
              href="/dashboard"
              className="rounded-md border border-slate-700 px-3 py-1.5 font-medium text-slate-200 hover:bg-slate-800"
            >
              Dashboard
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-2 py-4">
        <div id="swagger-ui" />
      </main>

      <Script
        src="https://unpkg.com/swagger-ui-dist@5.17.14/swagger-ui-bundle.js"
        strategy="afterInteractive"
        onLoad={() => setBundleLoaded(true)}
      />
      <Script
        src="https://unpkg.com/swagger-ui-dist@5.17.14/swagger-ui-standalone-preset.js"
        strategy="afterInteractive"
        onLoad={() => setPresetLoaded(true)}
      />
    </div>
  );
}
