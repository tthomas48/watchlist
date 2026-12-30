# UI standards

Practical UI conventions for the Watchlist web frontend (`frontend/src/`). The goal
is a consistent, accessible UI with minimal surprise: prefer existing patterns over
new ones, and extend the theme before adding one-off styling.

Related: [BUSINESS_LOGIC.md](./BUSINESS_LOGIC.md) (product rules), `AGENTS.md`
(project-wide conventions).

## Stack & foundations

- **UI library:** MUI 9 (`@mui/material`, `@mui/icons-material`) with Emotion.
  Keep using MUI for new UI; do not introduce a second component library.
- **Theme:** `frontend/src/theme.ts` is the source of truth for colors, typography,
  and component defaults. The app mounts `ThemeProvider` + `CssBaseline` in
  `frontend/src/index.jsx`.
- **Routing:** React Router 7. **Data fetching/mutations:** TanStack Query 5.
- **Forms:** `react-hook-form` is used for non-trivial forms (see `Watchable.jsx`).
- **Styling:** prefer MUI `sx` and theme overrides. Global CSS (`index.css`,
  `App.css`) should be rare and only for true globals/resets — not for component
  styling or theme values.

## Theme & visual tokens

<<<<<<< HEAD
- Use theme tokens, not hardcoded colors. Common tokens:
=======
- Use theme tokens, not hardcoded colors/sizes. Common tokens:
>>>>>>> b3cd276 (add ui standards)
  - `primary.main` / `primary.dark` — pink accent (actions, selected state).
  - `secondary.main` — muted green.
  - `background.default` (`#000000`) / `background.paper` (`#1e1e1e`) — surfaces.
  - `topBar.main` / `topBar.contrastText` — app bar only.
  - `text.primary` / `text.secondary` / `text.disabled`.
- For translucent tints, derive from the theme (`alpha(theme.palette.primary.main, 0.25)`)
  as `theme.ts` does; don't invent new hex colors in components.
- Respect the dark theme. Do not add light-theme assumptions (light backgrounds,
  hardcoded dark text, blue link colors) in component CSS.
- If a visual treatment is reused (or needs to apply to every instance of a MUI
  component), add/adjust a theme override in `theme.ts` instead of repeating `sx`.
- Icons come from `@mui/icons-material`. Keep icon choices consistent with nearby
  actions (e.g. `Edit`, `Delete`, `Check`, `Search`, `PlayArrow`).

## Layout & spacing

- Use MUI layout primitives (`Box`, `Stack`, `Grid`, `Container`) for structure.
- Prefer `Stack` for one-axis spacing/alignment; `Box` for small wrappers; `Grid`
  for responsive two-dimensional layout.
- Use theme spacing units in `sx` (`gap: 1`, `p: 2`, `mt: 0.5`) rather than raw
  pixel values, except where a fixed size is intentional (poster dimensions, icon
  sizes, viewport heights).
- Keep responsive behavior explicit with MUI breakpoint objects
  (e.g. `sx={{ width: { xs: '100%', sm: 'auto' } }}`), as in `App.jsx`.
- Avoid global CSS that changes MUI component layout globally (for example forcing
  widths on `.MuiStack-root` / `.MuiFormControl-root`). Scope layout to the
  component that needs it.

## Components & patterns

- **Prefer MUI components** over custom elements for standard UI: `Button`,
  `IconButton`, `TextField`, `Dialog`, `Menu`/`MenuItem`, `Tabs`/`Tab`, `Chip`,
  `Autocomplete`, `Checkbox`/`Switch`, `Alert`, `Typography`, etc.
- **Dialogs:** use `Dialog` + `DialogTitle` + `DialogContent` (+ `DialogActions`
  or `DialogTabActions` for tabbed/settings dialogs). Always give the dialog an
  accessible name: `aria-labelledby` pointing at the title `id` (see
  `SettingsDialog.jsx`, `BrowseFilterDialog.jsx`).
- **Menus:** anchor to the triggering button; close on selection; keep menu items
  as actions/navigation (use `MenuItem`).
- **Tabs:** pair `Tabs`/`Tab` with a tabpanel. Use `id` / `aria-controls` on the
  tab and `role="tabpanel"` / `aria-labelledby` on the panel (see the settings
  dialogs). Reuse/share one `TabPanel` pattern rather than copying variants.
- **Buttons:** use `Button` for labeled actions and `IconButton` for icon-only
  actions. Every icon-only button must have an `aria-label` (or visible tooltip
<<<<<<< HEAD
  text that provides the accessible name). Use MUI's default button casing
  (uppercase) for action/menu buttons; do not add `textTransform: 'none'` unless
  there is a specific, established exception. Keep label text style consistent
  within a surface (menu items use short action labels).
=======
  text that provides the accessible name). Use `textTransform: 'none'` only where
  the existing UI calls for sentence case labels.
>>>>>>> b3cd276 (add ui standards)
- **Chips:** use for compact selectable/filter state (see `BrowseFilterDialog.jsx`);
  reflect selection with `color`/`variant`, not custom colors.
- **Loading/empty/error states:** render an explicit state (`CircularProgress`,
  short `Typography` message, or an `Alert`) rather than a blank area. Reuse the
  existing message/alert patterns where present.

## Forms

- Use `TextField` for text input. Prefer MUI `Autocomplete` for searchable/select
  inputs; use `NativeSelect`/`Select` only when the lighter native/simple control
  is a clear fit and matches the surrounding screen.
- For non-trivial forms (validation, multiple fields, submit state), use
  `react-hook-form` as in `Watchable.jsx` / `WatchableEditor`.
- Labels are required (visible label, or an `aria-label`/`aria-labelledby` for
  compact controls). Don't rely on placeholder text as the only label.
- Keep submit/cancel actions grouped and visually consistent (dialog actions row,
  or the form's action area). Disable submit while a mutation is in flight when
  duplicate submission would be harmful.
- On mutation success, invalidate the relevant TanStack Query keys so the UI
  refreshes (see existing `queryClient.invalidateQueries(...)` usage).

## State, data, and feedback

- Server state lives in TanStack Query. Use stable query keys and invalidate after
  mutations; avoid duplicating server state in local component state.
- Local/persisted UI preferences use the existing `useLocalStorage` hook
  (e.g. list, sort, filters, view mode).
- User-visible success/error feedback goes through the existing message mechanism
  (`MessageContext` / `messageContext.sendMessage(...)`) rather than `console` or
  ad-hoc alerts. Messages should be short and specific.
- Route-level auth/bootstrap behavior is owned by `App.jsx` / the router; don't add
  parallel auth checks in leaf components.

## Accessibility checklist

MUI provides an accessible baseline; use it correctly:

- **Names:** every interactive control has an accessible name (label text,
  `aria-label`, or `aria-labelledby`). Icon-only buttons always need
  `aria-label`.
- **Dialogs:** `aria-labelledby` -> `DialogTitle id`; focus stays trapped by MUI
  Dialog (don't break it with custom focus handling unless necessary).
- **Tabs/menus/lists:** preserve MUI's keyboard behavior; keep tab/tabpanel ids
  wired up; don't make non-interactive elements clickable without the right role
  and keyboard support.
- **Keyboard:** all functionality reachable by mouse must work by keyboard.
  Custom clickable containers need `role`, `tabIndex`, and key handling — prefer a
  real `Button`/`ListItemButton`/`IconButton` instead.
- **Semantics/headings:** use meaningful headings (`Typography component="h1"` etc.
  where appropriate) and don't skip levels for visual effect; use `variant` for
  appearance.
- **Contrast & focus:** keep sufficient contrast against the dark background; don't
  remove focus indicators. Rely on theme colors/overrides for focus styling.
- **Images:** provide meaningful `alt` text for content images (posters/titles);
  decorative images use empty `alt=""`.
- **Motion/gestures:** swipe/gesture interactions (voting) must have an equivalent
  visible button/control path.

## File & naming conventions

- Frontend components live in `frontend/src/` as `PascalCase.jsx` (one component or
  a small, closely related group per file, matching existing practice). Colocate
  tests as `<Name>.test.jsx`.
- Hooks live in `frontend/src/hooks/` (`useX.js`/`.jsx`). Shared context in
  `frontend/src/context/`. API access goes through `frontend/src/service/api.js`.
- Keep new UI state and data flow consistent with nearby code: query/mutation in
  the component that owns the view, props for presentational children, context only
  for genuinely shared cross-tree state.

## When adding or changing UI

- Reuse an existing component/pattern first; check `theme.ts` before adding styles.
- Keep the change scoped; don't refactor unrelated screens in the same patch.
- Verify keyboard navigation and accessible names for any new interactive control.
- Run `pnpm run lint` and `pnpm test` (or the focused frontend test) for UI changes.
- If you introduce a new reusable pattern, update this guide with the decided
  convention.
