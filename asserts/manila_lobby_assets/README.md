# Manila Lobby UI Assets — Reference Sliced Pack

Source: user-approved lobby screenshot, 941 × 1672 px.

## Included assets
- Brand/logo scene crop
- Harbor scene reference crop
- Captain avatar
- Player name/level bar
- Coin and gold balance controls
- Settings, mail, and ranking shortcut buttons
- Create/join room, AI practice, and ranked-season cards
- System announcement strip
- Full six-item bottom navigation and six individual tab crops

## Deliberately excluded
- Quick Match card (user requested its removal)
- Energy/stamina UI
- Guild feature card in the main game-mode area

## Important limitation
The supplied source is a flattened screenshot, not a layered design file. This pack contains pixel crops, not fully reconstructed vector or independent art layers:
- Some crops retain their original wood/background texture.
- The harbor and logo crops include surrounding scene pixels and are not clean transparent layers.
- Text and balances should be recreated as live UI text for localization and dynamic values.
- The navigation source contains six items: Lobby, Rules, History, Collections, Ranks, Settings.

For production-quality reuse, the background, logo, frames, and icons should ultimately be redrawn or exported from the original layered source.

## Responsive usage
- Use crops as visual references or fixed-ratio image assets.
- Do not scale the full screenshot as a single image.
- Keep labels, balances, notification badges, and click targets as live UI.
- Preserve the existing visual hierarchy; use safe-area insets and adaptive spacing.
