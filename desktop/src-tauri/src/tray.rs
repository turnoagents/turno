//! The colored orb shared by the native tray on every desktop platform.

pub fn icon() -> tauri::image::Image<'static> {
    tauri::include_image!("icons/64x64.png")
}

#[cfg(test)]
mod tests {
    use super::icon;

    #[test]
    fn embedded_icon_has_complete_64px_rgba_pixels() {
        let image = icon();
        assert_eq!((image.width(), image.height()), (64, 64));
        assert_eq!(image.rgba().len(), 64 * 64 * 4);
    }

    #[test]
    fn orb_corners_are_fully_transparent() {
        let image = icon();
        for (x, y) in [(0, 0), (63, 0), (0, 63), (63, 63)] {
            assert_eq!(image.rgba()[(y * 64 + x) * 4 + 3], 0);
        }
    }

    /*
     * THE TRAY ICON IS THE PRODUCT MARK, NOT A COLOURED ORB (`ICON-MAC`, #66).
     *
     * This test used to demand saturated colour and more than 16 distinct colours in the middle of
     * the 64 px icon, which was true of the orb it was written for. The icon the app ships now is the
     * "t" mark: a light face on a dark tile, with one lilac dot. Its centre is the pale face, a
     * near-flat colour on purpose, so the old assertion failed on correct artwork and had been red in
     * every run since the redraw.
     *
     * What matters for a tray icon at 64 px, and what is checked here: the mark is drawn (light
     * against the tile), the tile is opaque where the icon is, and the corners stay transparent so
     * the system draws no box around it. The artwork's own proportions are tested where the pixels
     * are easy to reason about, in `desktop/src/icon.test.ts`.
     */
    #[test]
    fn the_tray_icon_draws_the_mark_on_an_opaque_tile() {
        let image = icon();
        let rgba = image.rgba();
        let at = |x: usize, y: usize| {
            let offset = (y * 64 + x) * 4;
            [
                rgba[offset],
                rgba[offset + 1],
                rgba[offset + 2],
                rgba[offset + 3],
            ]
        };
        let lightness = |p: [u8; 4]| {
            0.2126 * f32::from(p[0]) + 0.7152 * f32::from(p[1]) + 0.0722 * f32::from(p[2])
        };

        // The tile is solid inside: a tray icon with holes reads as noise at 16-24 px.
        for (x, y) in [(32, 6), (6, 32), (57, 32), (32, 57), (32, 32)] {
            assert_eq!(at(x, y)[3], 255, "({x},{y}) must be opaque");
        }

        // The mascot against its tile: the face is brighter than the ground beside it (40 apart in the
        // approved icon; a flat export measures 0).
        let face = lightness(at(32, 32));
        let ground = lightness(at(20, 20));
        assert!(
            face - ground > 30.0,
            "the mark must stand out from the tile: face {face:.0}, ground {ground:.0}"
        );

        /*
         * And the mark is drawn, not a flat square: across the middle of the tile there must be a
         * light run (the face) beside a dark one (the ground). A plain dark tile — the shape a broken
         * export produces — passed an earlier version of this check that only counted tones, because
         * its own antialiasing supplied two of them. Counting BRIGHT pixels is what fails it.
         */
        let middle = (0..64)
            .map(|x| lightness(at(x, 32)) > 160.0)
            .filter(|bright| *bright)
            .count();
        assert!(
            middle >= 8,
            "the mark's face must cross the middle of the icon: {middle} bright pixels in row 32"
        );
    }
}
