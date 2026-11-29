// Package web holds the embedded admin dashboard, player shell, viewers, theme,
// fonts, and the sync script (sync.js and inject.js) added to game pages.
package web

import "embed"

//go:embed theme.css tokens.css page-theme.js md.css prefs.js tips.js ui.js tour.js fx.js jump.js bookview.js book.css icons.svg icons-LICENSE.txt sync.js inject.js fonts admin shell viewer vendor guide templates duckling
var FS embed.FS
