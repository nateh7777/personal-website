# Nate Hill: Personal Site

A static portfolio built with plain HTML, CSS and JavaScript. It has no build step and no dependencies.

## Pages
| File | Purpose |
|---|---|
| `index.html` | Home: hero, bio teaser, experience |
| `about.html` | Biography, timeline, values |
| `positions.html` | Political positions, each linkable, e.g. `positions.html#ai-regulation` |
| `resume.html` | Resume |

## Still to fill in
- Link preview image: the `og:image` tag on every page still points to `images/placeholder-portrait.svg`

## Editing
- The header and footer are copied into every page. If you change one, change all four.
- Colors and fonts are variables at the top of `css/styles.css`. If you change fonts, also update the Google Fonts `<link>` in each page.

## Previewing locally
```sh
python3 -m http.server 8000
# then visit http://localhost:8000
```

## Deploying
Upload the folder to any static host, such as Netlify, GitHub Pages, Vercel or Cloudflare Pages. No build command is needed.
