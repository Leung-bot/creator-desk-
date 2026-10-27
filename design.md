# Design: CreatorDesk

Shared system for the internal creator records and follow-up workspace.

## System

- Genre: modern-minimal.
- Scope: app screens, existing sidebar shell and five destinations.
- Theme: brand; efficient, restrained, readable team records.
- Material: existing CreatorDesk name, green accent and system sans.
- Signature: the follow-up ledger, creator records and communication timeline.
- No invented operational figures, creator portraits or connected-mail claims.

## Tokens

`public/tokens.css` is the source of truth.

- Paper: `--color-paper`, `--color-paper-2`, `--color-paper-3`, `--color-surface`.
- Type: `--color-ink`, `--color-ink-2`, `--color-muted`.
- Accent: `--color-accent` retains the existing #227957 brand green.
- State: error, warn and success roles, paired with explicit labels.
- Families: `--font-body`, `--font-display`; system sans for all app content.
- Scale: body 16px, controls/tables 14px, metadata 12px, primary heads 30px.
- Spacing: 2, 4, 8, 12, 16, 24, 32, 48, 64, 96px via `--space-*`.
- Radius: control 6px, containment 10px, dialog 14px.
- Canvas: 1440px capped main content, 224px sidebar, responsive gutters.

## Controls

- Primary: green fill, light ink, 44px minimum hit target.
- Secondary: outline or text; same radius and target height.
- Every filter has a visible label, consistent height and native keyboard behavior.
- Icons are functional, plain stroke SVGs; no emoji or decorative status dots.
- Focus is instant with an outline; disabled states include fill, ink and cursor.

## Screens

- Overview: divided figures, priority follow-ups, project state and recent profiles.
- Creators: aligned filter row and ledger; phone layout retains identity and action.
- Projects: horizontal ledger with separate brief, status, progress and actions.
- Follow-ups: date segments and owner filter; overdue records carry text and color.
- Detail: shared creator facts, independent project records, manual activity timeline.
- Settings: explicit disconnected-mail state, members and operation history.

## Motion

Still interface. No page reveals or decorative animation. Press feedback only.
Reduced-motion support applies globally. No animated layout properties.

## Exports

`public/tokens.css`, `public/base.css`, `public/style.css`, `public/crm.css`.
Business logic and API contracts remain in their existing modules.
