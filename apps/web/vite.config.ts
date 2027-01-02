import { defineConfig, type Plugin, type Rolldown } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/** First part of the path → page file. The other pages load after the app script has started. */
const PAGE_FILES: Record<string, string> = {
  '': 'DashboardPage',
  transactions: 'TransactionsPage',
  add: 'AddPage',
  mails: 'MailsPage',
  statements: 'StatementsPage',
  ai: 'AiActivityPage',
  settings: 'SettingsPage',
  login: 'AuthPage',
  register: 'AuthPage',
};

/**
 * Inline script that fetches the files of the page being opened together with the app script.
 * Without a token every private page leads to sign-in, as in src/main.tsx.
 */
function pagePreloadScript(bundle: Rolldown.OutputBundle): string {
  const chunks = Object.values(bundle).filter((f) => f.type === 'chunk');
  const entry = chunks.find((c) => c.isEntry);
  const filesOf = (name: string) => {
    const files = new Set<string>();
    const add = (file: string) => {
      const chunk = chunks.find((c) => c.fileName === file);
      if (!chunk || chunk === entry || files.has(file)) return;
      files.add(file);
      chunk.imports.forEach(add);
    };
    add(chunks.find((c) => c.facadeModuleId?.endsWith(`/${name}.tsx`))?.fileName ?? '');
    return [...files].filter((f) => !entry?.imports.includes(f));
  };
  const map = Object.fromEntries(Object.entries(PAGE_FILES).map(([path, name]) => [path, filesOf(name)]));
  return `<script>
      (function () {
        var files = ${JSON.stringify(map)}, name = location.pathname.split('/')[1], token = null;
        try { token = localStorage.getItem('finobix_access_token'); } catch (e) {}
        if (!token && !/^(register|privacy|terms)$/.test(name)) name = 'login';
        (Object.hasOwn(files, name) ? files[name] : []).forEach(function (file) {
          var link = document.createElement('link');
          link.rel = 'modulepreload';
          link.href = '/' + file;
          document.head.appendChild(link);
        });
      })();
    </script>`;
}

/** Lets the start screen in index.html paint at once, and opens the API connection early. */
function fastStart(): Plugin {
  let apiUrl = '';
  return {
    name: 'finobix-fast-start',
    configResolved(config) {
      apiUrl = (config.env.VITE_API_URL as string | undefined) ?? '';
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle }) {
        // A stylesheet in <head> blocks the first paint, so the app CSS goes after the start screen.
        const css: string[] = [];
        let out = html.replace(/\s*<link rel="stylesheet"[^>]*href="\/assets\/[^>]*>/g, (tag) => {
          css.push(tag.trim());
          return '';
        });
        out = out.replace('<!-- app-css -->', css.join('\n    '));
        if (bundle) out = out.replace('</head>', `  ${pagePreloadScript(bundle)}\n  </head>`);
        const origin = URL.canParse(apiUrl) ? new URL(apiUrl).origin : null;
        return origin ? out.replace('</title>', `</title>\n    <link rel="preconnect" href="${origin}" crossorigin />`) : out;
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), fastStart()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Changes rarely, so it stays in the browser cache between deploys.
            { name: 'vendor', test: /node_modules[\\/](react|react-dom|react-router|scheduler|@tanstack)[\\/]/, priority: 3 },
            // Icons and helpers used by several pages: one file instead of a request for each.
            { name: 'shared', test: /node_modules[\\/]lucide-react[\\/]|apps[\\/]web[\\/]src[\\/]lib[\\/]|packages[\\/]/, minShareCount: 2, priority: 2 },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
