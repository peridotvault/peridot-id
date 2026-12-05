# Navigation runtime

Scope: application shells that route between screens, including SPAs hosted in a browser, a PWA, or a native webview (Tauri, Capacitor). Ownership still follows [structure](structure.md): the shell and route registration are composition, screen content belongs to features, and only feature-independent behavior goes to shared.

Routing hierarchy is covered in [routing](routing.md). This file covers runtime behavior: what owns navigation state, how screens enter and leave the DOM, how overlays bind to history, how data outlives screens, and how the shell survives standalone and webview hosts.

## URL owns navigation state

- Every screen is addressable by URL. A route switch must change the URL, never a `useState` screen index or a conditional render that swaps page components.
- Render one route at a time. The previous route unmounts on navigation; do not implement a page stack, keep-alive cache, or CSS-hidden mounted pages to preserve scroll or data. Preserve those through the router and the data cache instead.
- Forward navigation pushes (`navigate('/items/1')`); going back pops (`navigate(-1)`). Browser Back, Android Back, and webview back gestures then work without custom handlers.
- Do not intercept `popstate` to re-implement history. Let the router react to it; derive overlay and screen state from the resulting location.
- State belongs in the URL when it decides *which screen or overlay* the user sees. Local state stays local for inline behavior (an expanded row, a text field, a selected tab inside one screen).

## Choose the surface

Pick by the nature of the content, not by how easy the component is to open. Commitment grows from transient feedback to overlay to page.

Ask in order:

1. Must it be linkable, shareable, or survive a reload? Use a page.
2. Will the user return to it, or is it a multi-step task? Use a page.
3. Does it only refine the current context, which must stay intact? Use an overlay.
4. Is it a short result of an action already visible, with no decision to make? Use transient feedback.
5. Does it require correction, confirmation, or another action? Not transient: use inline feedback, an overlay, or a page.

| Surface | Use when | Do not use for |
| --- | --- | --- |
| Page | Destination with its own data and URL; long or resumable task; Back is meaningful; state must survive reload | Confirmation, or a short edit that would discard the current scroll and selection |
| Overlay (sheet/dialog) | Focused subtask over the current screen; short content; dismiss returns to the same place | Long scrolling or multi-step flows; content the user should link and return to later |
| Transient feedback (toast) | Confirming an action whose result is already on screen; one line; no decision | Errors that need action, validation, or the only record of an important result |

A page unmounts the previous screen and rebuilds from the URL and cache. An overlay keeps the screen underneath and must be URL-bound. Transient feedback has no URL, because it is not a destination and must not survive Back or reload.

## Route model

- One persistent layout route owns the shell: header, tab bar, scroll container, and safe-area padding. Child routes render into its outlet.
- Secondary screens are child paths with their own URL, not overlays.
- Overlays are either a search parameter on the current path (`?sheet=detail&id=42`) or a route rendered as an overlay over a background location. Prefer the lighter option that fits: query parameters for a sheet/dialog on the same screen, modal routes for overlays that need their own deep link and loader.
- Provide an explicit not-found route and a route error boundary at the shell level.
- Stack overlays on top of the screen so Back closes only the overlay. A deep link straight into an overlay must still render its parent screen underneath when the pattern needs it, and must close to a canonical parent instead of exiting the app.

## Push and pop transitions

- Use the View Transitions integration offered by the router or UI framework. Never keep both route trees mounted to animate between them; the API snapshots the outgoing DOM and animates snapshots, not two live trees.
- `@view-transition { navigation: auto; }` applies to cross-document navigations only. In an SPA it does nothing for client-side route changes; the router must initiate the transition.
- Animate the outlet/root snapshot with a short slide or fade (roughly 150–250 ms). Direction comes from navigation intent: forward slides in from the trailing edge, back slides out to it.
- Browser Back/Forward may skip the animation because popstate updates are synchronous. Accept an instant pop instead of delaying history or blocking input. Do not force animation by rendering the previous route again.
- Respect `prefers-reduced-motion: reduce` and disable transitions there.
- A transition is decorative: navigation and unmounting must work with View Transitions unsupported.

## URL-bound overlays

- Opening pushes the parameter or route; closing goes back. Then the OS Back button and the in-app close button perform the same history pop.
- Render the overlay conditionally from the URL. When the parameter disappears the component unmounts, its effects clean up, in-flight requests abort, and listeners/subscriptions are released. Never "close" with `display: none`, `visibility: hidden`, or an `open={false}` that leaves the tree mounted.
- Use a real dialog: `role="dialog"` with `aria-modal="true"` and an accessible name, or the native `<dialog>` element opened with `showModal()`. Trap focus, move focus inside on open, restore it on close, and allow Escape to dismiss through history pop.
- Lock background scroll and make the background inert while the overlay is open, then release both on unmount.
- When the overlay was deep-linked as the first history entry, Back would leave the app. Detect that case and close with a replace to the parent URL instead.
- Do not open an overlay with `replace`, or Back will not close it.

## Cache data, not DOM

- Server state lives in a query cache (the project's query library or router loader cache) keyed by URL parameters. Client-only state lives in the existing store or local state. Both are created once at the application root, outside route components.
- Do not copy fetched server data into a global client store; one owner per datum. Do not hold fetched data in component state that dies with the route.
- Tune the cache so Back paints instantly: a non-zero freshness window, a retention window longer than the time a user is likely to return, and background refetch instead of a blocking spinner.
- Abort or ignore requests for routes the user already left. Invalidate on mutation. Bound the cache (entry count and age) and clear it on sign-out so a standalone session does not grow without limit.
- Scroll restoration is router behavior, not a reason to keep the previous page mounted.

## Code splitting

- Split secondary routes so the initial bundle contains the shell plus the first screen. Keep the landing route and shell eager.
- Keep the fallback boundary inside the persistent layout so the header and tab bar do not flash while a route chunk loads. Use one boundary, not one per component.
- Prefer router-native lazy routes when the router offers them (loaders and actions load with the component). `React.lazy` plus `Suspense` is the portable fallback.
- Prefetch on intent for the next likely screen when the router supports it; this is what makes navigation feel native.
- Do not split small shared primitives or every component; it adds requests without shrinking meaningful bytes.

## PWA and webview shell (only when requested)

Apply this section only when the product is explicitly delivered as an installable PWA or wrapped in a native webview. A normal browser app needs no manifest, service worker, or safe-area padding; do not add them by default.

- Manifest: `display: "standalone"`, stable `name`/`short_name`, `start_url`, `scope`, `theme_color`, `background_color`, and 192/512 px icons plus a `maskable` icon. Without a maskable icon the launcher crops the logo.
- Service worker: precache the shell and hashed static assets, provide a navigation fallback to the app shell for client routes, and clean outdated caches. Cache API GETs only when responses are public or safely per-user, with an expiry; never serve authenticated data from a shared cache across accounts.
- Ship an update path: activate the new worker, drop superseded caches, and avoid stranding users on a stale shell.
- `viewport-fit=cover` is required. Without it, `env(safe-area-inset-*)` resolves to zero and safe-area padding silently does nothing.
- Apply safe-area padding to the chrome that touches the screen edge (header, tab bar, sheet), not to the page background, and use `max()` with a base spacing value. Use `100dvh` instead of `100vh` for mobile browsers with dynamic toolbars.
- `overscroll-behavior`, tap-highlight suppression, and `touch-action` reduce browser tells in a standalone or webview host only. Do not disable zoom or text selection inside inputs; that breaks accessibility.

## Review checklist

- Screen changes alter the URL and unmount the previous route.
- Back pops history; overlays close before the screen does.
- Overlays are conditionally rendered from the URL and clean up on close.
- Cached server data paints the previous screen instantly after Back.
- Page, overlay, and transient feedback were chosen deliberately; no modal for long tasks or toast for actionable errors.
- Secondary routes are split and the shell does not flash.
- PWA and webview concerns are present only when the product asked for them.

Adapter implementations: [React](frameworks/react-navigation.md). Other frameworks map the same rules onto their own router and transition APIs; do not add Arctis route filename requirements.
