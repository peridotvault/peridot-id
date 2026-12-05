# React navigation patterns

Scope: React applications with client-side routing. The binding rules are in [navigation](../navigation.md); Arctis React SPA route ownership is in [React routing](react-routing.md). Code below is illustrative, not a required stack: use the router, data layer, and build tool the project already has, and map these patterns onto their APIs. Do not add React Router, a query library, or a PWA plugin to a project that does not need it.

## Persistent layout

One layout renders the chrome and the active route. Navigating replaces the route contents; the previous screen unmounts.

```tsx
// React Router example. Next.js uses layout.tsx; other routers use their own outlet.
export function AppShell() {
  return (
    <div className="app-shell">
      <header className="app-header">…</header>
      <main className="app-scroll">
        <Outlet />
      </main>
      <nav className="app-tabbar">…</nav>
      <ScrollRestoration />
    </div>
  );
}
```

Do not use `<Activity>`, a page stack, or cached route elements to keep the previous screen alive. That retains DOM and state at the cost of memory, which is what this architecture avoids. Tab bars use real paths and router links, not local state that swaps components.

## Splitting routes

`React.lazy` and `Suspense` work with any router. Keep the shell and the landing screen eager; split secondary screens.

```tsx
const SettingsPage = lazy(() => import('../pages/settings'));

<Suspense fallback={<RouteFallback />}>
  <SettingsPage />
</Suspense>
```

```tsx
// Router-native lazy loading is better where it exists: it loads loaders/actions
// with the component. React Router data mode example.
{ path: 'settings', lazy: async () => ({ Component: (await import('../pages/settings')).default }) }
```

Put the fallback inside the persistent layout so the header and tab bar do not flash. Prefer router-native prefetch on intent when available; do not split the shell or every small component.

## Push and pop

Forward navigation pushes a new entry; Back pops. Do not replace the URL or hide the old screen to simulate movement.

```ts
// React Router example. Use the installed router's push/back API.
export function useAppNavigate() {
  const navigate = useNavigate();
  return {
    push: (to: string) => navigate(to),
    back: () => navigate(-1),
  };
}
```

Never intercept `popstate` to re-implement history. Hardware Back, browser Back, and gestures then work unchanged, including inside a webview.

## Transitions

- Use the View Transitions integration provided by the installed router or React version, if any. Do not call `document.startViewTransition` around a React render yourself; ownership of the transition must stay with the router/React integration.
- If no integration exists, either skip page animation or use a short CSS enter animation on the route container. Navigation must never wait on an animation.
- `@view-transition { navigation: auto; }` is for cross-document navigation only; it does not animate SPA route changes.
- The API snapshots the outgoing screen. Do not keep both screens mounted to animate them.
- Back/forward may skip the animation because popstate updates are synchronous. Accept the instant pop; never delay or intercept Back.
- Add `prefers-reduced-motion: reduce` and disable animations there.

A directional push animation, when the integration exposes CSS pseudo-elements, looks like this:

```css
::view-transition-old(*),
::view-transition-new(*) {
  animation-duration: 220ms;
}

html[data-nav='forward']::view-transition-old(*) {
  animation-name: slide-out-left;
}
html[data-nav='forward']::view-transition-new(*) {
  animation-name: slide-in-right;
}

@keyframes slide-out-left {
  to { transform: translateX(-24%); opacity: 0; }
}
@keyframes slide-in-right {
  from { transform: translateX(24%); opacity: 0; }
}

@media (prefers-reduced-motion: reduce) {
  ::view-transition-group(*),
  ::view-transition-old(*),
  ::view-transition-new(*) {
    animation: none !important;
  }
}
```

Set the `data-nav` attribute before navigating if the router does not provide transition types. Treat it as progressive enhancement.

## URL-bound overlays

Opening pushes the parameter or overlay route; closing goes back. The overlay renders only while the URL says so, so closing unmounts it and releases its effects.

```tsx
// React Router example. Map to the installed router's search-param API.
export function useItemSheet() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const open = params.get('sheet') === 'item';

  function openSheet(id: string) {
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.set('sheet', 'item');
      next.set('id', id);
      return next;
    });
  }

  function closeSheet() {
    // A deep link has no in-app entry to pop back to.
    if (location.key === 'default') {
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete('sheet');
          next.delete('id');
          return next;
        },
        { replace: true },
      );
      return;
    }
    navigate(-1);
  }

  return { open, openSheet, closeSheet };
}
```

Render a real dialog so focus handling comes from the platform. A design-system dialog is fine; the URL binding stays the same.

```tsx
function ItemSheet({ open, onClose, id }: ItemSheetProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="item-sheet-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id="item-sheet-title">Item</h2>
      <ItemDetail id={id} />
    </dialog>
  );
}
```

Use an overlay route with a background location instead when the overlay needs its own loader or deep link and must sit over a specific parent screen. The rule is unchanged: the location owns the overlay.

## Transient feedback

Toasts are not destinations: keep them out of the URL and out of route components, and unmount them on dismiss instead of hiding them with CSS. Mount the live region once in the shell; features own their messages.

- Routine confirmation: polite announcement, auto-dismiss, pause while hovered or focused, always dismissible.
- Error that needs action: assertive announcement, no auto-dismiss, and keep the action or the message visible until resolved. Prefer inline feedback when the error belongs to a field.
- One line, no detail the user must read again. Never the only record of an important result.
- Do not use a toast for a decision, a multi-line explanation, or a result that must survive navigation.

```tsx
// Mounted once in the shell. Items are inserted and removed, never CSS-hidden.
<div role="status" aria-live="polite" className="toast-region">
  {toasts.map((toast) => (
    <div key={toast.id} className="toast">
      {toast.message}
      {toast.action && (
        <button onClick={toast.action.run}>{toast.action.label}</button>
      )}
    </div>
  ))}
</div>
```

Use a separate `role="alert"` region for errors; do not mix tones in one polite region. An error announced politely can arrive after the user has moved on.

## Cached data

Keep server state in the project's query cache (TanStack Query, SWR, RTK Query, Apollo, or a router loader cache) and client-only state in the existing store or local state. Both live outside route components.

- Non-zero staleness so Back paints instantly, and a cache lifetime longer than the time a user is likely to return.
- Background refetch instead of a blocking spinner.
- Abort or ignore requests for routes the user has left.
- One owner per datum; do not copy fetched data into a client store.
- Bound the cache and clear it on sign-out.

With a query library that exposes these options, the shape is:

```ts
useQuery({
  queryKey: ['item', id],
  queryFn: ({ signal }) => fetchItem(id, signal),
  staleTime: 60_000,
});
```

## PWA and webview shell (optional)

Apply this section only when the user explicitly wants an installable app or a native webview wrapper. A normal browser app does not need a manifest, a service worker, or safe-area padding, and the skill must not add them by default.

When it is requested:

- Manifest: `display: "standalone"`, stable name, `start_url`, `scope`, colors, 192/512 icons plus a `maskable` icon.
- Service worker: precache the shell and hashed assets, fall back to the shell for client routes, clean outdated caches, and ship an update path.
- Cache only public or safely per-user GET responses, with an expiry. Never let one account's authenticated responses serve another.
- `viewport-fit=cover` is required, or `env(safe-area-inset-*)` is zero.
- Apply safe-area padding to the chrome at the screen edges, not the scroll container, and use `100dvh` over `100vh`.
- `overscroll-behavior` and tap-highlight suppression reduce browser tells. Do not disable zoom or input text selection.

Vite projects can use `vite-plugin-pwa`; other build tools use their own plugin or a hand-written service worker. The configuration is build-tool-specific, not a React requirement:

```ts
// vite.config.ts — only for a Vite app that is actually shipping as a PWA.
VitePWA({
  registerType: 'autoUpdate',
  includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
  manifest: {
    name: 'App',
    short_name: 'App',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    icons: [
      { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
      { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
      { src: 'pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  },
  workbox: {
    globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
    navigateFallback: '/index.html',
    cleanupOutdatedCaches: true,
  },
});
```

```html
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
```

```css
.app-shell {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  overscroll-behavior-y: none;
}

.app-header {
  padding-top: max(0.5rem, env(safe-area-inset-top));
}

.app-tabbar {
  padding-bottom: max(0.5rem, env(safe-area-inset-bottom));
}
```

The same shell rules apply inside a Tauri or Capacitor webview. Add no host-specific navigation code; hardware Back already maps to history.
