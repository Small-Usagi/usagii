//! Pixels and points: making a picture smaller, hiding parts of it, and where a point is on all screens together.

/// Shrinks a picture by averaging, so that it fits `max` pixels on its longer side. Input and output are RGB.
pub fn shrink(rgb: &[u8], width: usize, height: usize, max: usize) -> (Vec<u8>, usize, usize) {
    let longest = width.max(height);
    if longest <= max {
        return (rgb.to_vec(), width, height);
    }
    let (w, h) = (
        (width * max / longest).max(1),
        (height * max / longest).max(1),
    );
    let mut out = Vec::with_capacity(w * h * 3);
    for y in 0..h {
        let (top, bottom) = (y * height / h, ((y + 1) * height / h).max(y * height / h + 1));
        for x in 0..w {
            let (left, right) = (x * width / w, ((x + 1) * width / w).max(x * width / w + 1));
            let mut sum = [0usize; 3];
            for row in top..bottom {
                let part = &rgb[(row * width + left) * 3..(row * width + right) * 3];
                for pixel in part.as_chunks::<3>().0 {
                    for (total, value) in sum.iter_mut().zip(pixel) {
                        *total += usize::from(*value);
                    }
                }
            }
            let count = (bottom - top) * (right - left);
            out.extend(sum.map(|total| (total / count) as u8));
        }
    }
    (out, w, h)
}

/// A rectangle on the screen: left, top, right, bottom.
pub type Edges = (i32, i32, i32, i32);

/// Paints rectangles of the screen black in an RGB picture whose corner is at `left`, `top`.
pub fn black_out(rgb: &mut [u8], (width, height): (usize, usize), (left, top): (i32, i32), hidden: &[Edges]) {
    for &(from_x, from_y, to_x, to_y) in hidden {
        let clamp = |value: i32, from: i32, max: usize| {
            value.saturating_sub(from).clamp(0, max as i32) as usize
        };
        let (from, to) = (clamp(from_x, left, width), clamp(to_x, left, width));
        for row in clamp(from_y, top, height)..clamp(to_y, top, height) {
            rgb[(row * width + from) * 3..(row * width + to.max(from)) * 3].fill(0);
        }
    }
}

/// A point in the units `SendInput` takes: 0 to 65,536 across all screens. A screen left of or above the main one
/// has negative coordinates.
pub fn across_screens(value: i32, start: i32, size: i32) -> i32 {
    let size = i64::from(size.max(2));
    (((i64::from(value) - i64::from(start)) * 65_536 + size / 2) / size) as i32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_big_picture_shrinks_and_keeps_its_shape() {
        let (same, w, h) = shrink(&[7; 2 * 2 * 3], 2, 2, 10);
        assert_eq!((same.len(), w, h), (12, 2, 2));
        let (small, w, h) = shrink(&vec![200; 40 * 20 * 3], 40, 20, 10);
        assert_eq!((w, h), (10, 5));
        assert!(small.len() == 150 && small.iter().all(|value| *value == 200));
    }

    #[test]
    fn hidden_parts_turn_black_and_nothing_else_does() {
        // A window at (-10, 5), 4 by 3 pixels, with a field over its middle and one that sticks out.
        let mut rgb = vec![9u8; 4 * 3 * 3];
        black_out(&mut rgb, (4, 3), (-10, 5), &[(-9, 6, -7, 7), (-7, 7, 50, 50), (0, 0, -20, -20)]);
        let dark: Vec<usize> = (0..12).filter(|pixel| rgb[pixel * 3..pixel * 3 + 3] == [0, 0, 0]).collect();
        assert_eq!(dark, [5, 6, 11]);
    }

    #[test]
    fn every_pixel_of_every_screen_is_reachable() {
        // A 1920 wide screen left of a 2560 wide main one, and a taller one above.
        for (start, size) in [(-1920, 4480), (0, 1920), (-1440, 2880)] {
            for pixel in start..start + size {
                let sent = i64::from(across_screens(pixel, start, size));
                let back = (sent * i64::from(size) + 32_768) / 65_536 + i64::from(start);
                assert_eq!(back, i64::from(pixel));
                assert!((0..=65_536).contains(&sent));
            }
        }
    }
}
