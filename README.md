# Vault City

**See your Obsidian vault as a rotating 3D hologram city.**

Every note is a building. Folders are districts, links are roads with little cars driving along them, and your main note is the tallest tower, standing in the central plaza with a beacon on top. Notes you edited lately have their lights on. Brand-new notes have a construction crane next to them. The city grows outward as you write: in every district the oldest notes stand in the middle and the newest at the edge.

![Vault City overview](images/vault-city-overview.png)

## Features

- **One building per note.**
  - **Height** grows with how long the note is (or, if you prefer, how many links it has).
  - **Footprint** grows with how many links it has.
  - Buildings come in different styles: towers with rooftop units and water tanks, setback skyscrapers with terraces, round towers with helipads, spires, and small houses with pitched roofs, chimneys, porch lights and picket fences.
  - Every window is drawn, with window frames, cornices and floor bands. Towers have a lit glass lobby with a door and a canopy. Some have balconies, rooftop gardens, solar panels or a lit crown. Tall buildings have antennas and blinking red aviation lights.
- **Districts are folders.** Each folder gets its own block of streets, packed around the central plaza. A big folder is split into its subfolders automatically, so a vault with everything under `Projects/` still gets one district per project. Empty lots become small parks with trees.
- **The Main Note is the tallest tower,** in the central plaza, with lit crowns at every setback, a spire and a beacon whose beam sweeps across the sky. It is chosen in this order:
  1. the note you pick in settings
  2. a note with `city: main` in its frontmatter
  3. a note called *Main Note*, *Home*, *Index* or *README*
  4. your most linked note
- **Lights on.** Windows light up (warm yellow) in notes you edited in the last 7 days. The more recently, the more windows.
- **Construction cranes** stand next to notes created in the last 3 days.
- **Roads and traffic.** Links are roads that follow the street grid. Cars with headlights and tail lights drive along them. Hover a building to light up its roads and fade everything else.
- **A detailed ground:** curbs and paved sidewalks, zebra crossings at every junction, avenues with a double centre line and lanes, street lamps and street trees, and property lines. Empty lots become parks (some with a pond), parking lots with parked cars, or small squares with a fountain and benches. The central plaza has fountains, benches and lamps.
- **Night or sunset.** Pick a sunset sky in settings: a glowing sky, a low sun and pink and gold clouds that stay in place as the city turns, with the buildings drawn as dark silhouettes against it.
- **Buildings rise out of the ground** when the city opens and whenever you create a note.
- **Views:** fit the whole city, fly to the Main Note, a map view from straight above, and a street view at ground level.

![Sunset](images/vault-city-sunset.png)

![Street view at sunset](images/vault-city-sunset-street.png)

![Map view from above](images/vault-city-map.png)

![Hovering a building lights up its roads](images/vault-city-roads.png)

## How to install

### With BRAT
1. Install and turn on the **BRAT** community plugin.
2. Run the command **BRAT: Add a beta plugin for testing**.
3. Paste `https://github.com/jakecamaj/vault-city` and confirm.

### By hand
1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/jakecamaj/vault-city/releases/latest).
2. Put them in a folder called `vault-city` inside your vault's `.obsidian/plugins/` folder.
3. Restart Obsidian and turn on **Vault City** in **Settings → Community plugins**.

## How to use it

- **Open it:** click the building icon in the left ribbon, or run **Vault City: Open the city** from the command palette. It also opens once by itself after you install it.
- **Move around:** drag to rotate. Shift-drag or right-drag to pan along the ground. Scroll or pinch to zoom. Double-click a building to fly to it, or empty space to fit the city.
- **Buildings:**
  - **Hover** a building to see its district, about how many words and links it has, and when you last edited it. Hold Cmd/Ctrl for Obsidian's page preview.
  - **Click** a building to open the note (Cmd/Ctrl-click opens it in a new tab).
  - **Right-click** a building to make it the Main Note or fly to it.
- **Toolbar:** fit the city, fly to the Main Note, map view, street view, auto-rotate on/off, traffic on/off, cycle building names, make the open note the Main Note, settings, and a search box (press Enter to fly to a building).
- **Commands:** open the city (in a tab or the right sidebar), make the current note the Main Note, fly to the current note.

## Settings

- **City:** the Main Note, and whether big folders split into their subfolders.
- **Buildings:** height by note length or by links; how many days windows stay lit; how many days cranes stay up (0 turns them off).
- **Roads and traffic:** roads always, smart (all roads up to 800, otherwise on hover) or only on hover; traffic on/off and how much.
- **Look:** white or cyan hologram or your accent colour, the window light colour, detail, brightness, glow, building names, district names, night or sunset sky, stars.
- **Motion:** auto-rotate and its speed, and whether to follow your system's *Reduce motion* setting. It does by default; while it's on, the city stays still.
- **Notes:** folders to hide, and whether to always open notes in a new tab.

## Privacy and performance

Vault City never reads the text of your notes. It sends nothing over the network and changes none of your files.

To draw the city, it needs the list of every note in your vault. Here is exactly what it uses:

- **The list of notes** (`vault.getMarkdownFiles`): each note's path, name, size in bytes, and created and modified dates. The size sets the building's height (about 6 bytes per word); the dates set the lights and cranes and the order in each district.
- **Links between notes** (`metadataCache.resolvedLinks`): Obsidian's own index of which notes link to which. These become the roads.
- **Frontmatter** (`metadataCache.getFileCache`): only to look for `city: main`, which makes a note the Main Note.
- **Vault, index and file-open events:** to redraw when you create, change, rename, delete or open a note.

It saves nothing except its own settings.

Every release file has a GitHub artifact attestation. To check that a downloaded `main.js` was built from this repository, run:

```bash
gh attestation verify main.js -R jakecamaj/vault-city
```

It draws everything itself on a canvas, without WebGL or other libraries. On a typical laptop a vault of 180 notes draws in about 8 ms per frame and 800 notes in about 13 ms (about 18 ms with the sunset sky). Big vaults automatically get fewer points per building. If it feels slow on your device, lower **Detail** in settings.

## Tests

`test/check.js` checks the city layout: districts, no overlapping buildings or districts, the Main Note in the middle, oldest notes at the centre of each district, lights and cranes. Run it with `node test/check.js`.

## Licence

[MIT](LICENSE)
