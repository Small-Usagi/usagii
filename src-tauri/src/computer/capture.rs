//! Pictures of one window, without its passwords.

use super::picture::{black_out, shrink};
use super::target::Target;
use crate::platform;
use base64::Engine as _;
use serde_json::{json, Value};
use windows_sys::Win32::Foundation::{HWND, RECT};
use windows_sys::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC,
    SelectObject, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS,
};
use windows_sys::Win32::Storage::Xps::PrintWindow;

const MAX_SIDE: usize = 1366;
const MAX_FILE_BYTES: usize = 2 * 1024 * 1024;
const MAX_PIXELS_BYTES: usize = 256 * 1024 * 1024;
/// How often a window may move while its picture is taken.
const TRIES: usize = 3;
const PRINT_FULL_CONTENT: u32 = 2;

fn failed() -> String {
    "no_picture".to_string()
}

/// Without knowing where passwords are there is no picture.
fn passwords(target: &Target) -> Result<Vec<super::picture::Edges>, String> {
    platform::windows::password_rects(target.hwnd as isize).map_err(|_| failed())
}

fn same(one: &RECT, other: &RECT) -> bool {
    (one.left, one.top, one.right, one.bottom) == (other.left, other.top, other.right, other.bottom)
}

pub fn photograph(target: &Target) -> Result<Value, String> {
    for _ in 0..TRIES {
        let rect = target.rect()?;
        let (width, height) =
            (rect.right.saturating_sub(rect.left), rect.bottom.saturating_sub(rect.top));
        // A field that moved or appeared in the meantime is in the second list.
        let mut hidden = passwords(target)?;
        let mut rgb = print(target.hwnd, width, height)?;
        // The handle could have passed to Usagii or another app during capture.
        target.check()?;
        hidden.extend(passwords(target)?);
        // The fields' places are on the screen, so they only fit the picture while the window stays put.
        if !same(&rect, &target.rect()?) {
            continue;
        }
        let (width, height) = (width as usize, height as usize);
        black_out(&mut rgb, (width, height), (rect.left, rect.top), &hidden);
        return encode(&rgb, width, height);
    }
    Err(failed())
}

/// The window as RGB, also where other windows cover it.
fn print(hwnd: HWND, width: i32, height: i32) -> Result<Vec<u8>, String> {
    let byte_len = (width as usize)
        .checked_mul(height as usize)
        .and_then(|pixels| pixels.checked_mul(4))
        .filter(|&bytes| bytes > 0 && bytes <= MAX_PIXELS_BYTES)
        .ok_or_else(failed)?;
    let mut pixels = vec![0u8; byte_len];
    let read = unsafe {
        let screen = GetDC(std::ptr::null_mut());
        if screen.is_null() {
            return Err(failed());
        }
        let memory = CreateCompatibleDC(screen);
        let bitmap = CreateCompatibleBitmap(screen, width, height);
        let read = !memory.is_null() && !bitmap.is_null() && {
            let before = SelectObject(memory, bitmap);
            let printed = PrintWindow(hwnd, memory, PRINT_FULL_CONTENT);
            SelectObject(memory, before);
            let mut info: BITMAPINFO = std::mem::zeroed();
            info.bmiHeader = BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                ..std::mem::zeroed()
            };
            let lines = GetDIBits(
                memory,
                bitmap,
                0,
                height as u32,
                pixels.as_mut_ptr().cast(),
                &mut info,
                DIB_RGB_COLORS,
            );
            printed != 0 && lines == height
        };
        if !bitmap.is_null() {
            DeleteObject(bitmap);
        }
        if !memory.is_null() {
            DeleteDC(memory);
        }
        ReleaseDC(std::ptr::null_mut(), screen);
        read
    };
    if !read {
        return Err(failed());
    }
    Ok(pixels.as_chunks::<4>().0.iter().flat_map(|p| [p[2], p[1], p[0]]).collect())
}

/// As a PNG that fits the limits; one with too much detail gets smaller.
fn encode(rgb: &[u8], width: usize, height: usize) -> Result<Value, String> {
    let mut side = MAX_SIDE;
    loop {
        let (small, w, h) = shrink(rgb, width, height, side);
        let mut file = Vec::new();
        let mut encoder = png::Encoder::new(&mut file, w as u32, h as u32);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        encoder
            .write_header()
            .and_then(|mut writer| writer.write_image_data(&small))
            .map_err(|_| failed())?;
        if file.len() <= MAX_FILE_BYTES {
            return Ok(json!({
                "data": base64::engine::general_purpose::STANDARD.encode(&file),
                "width": w,
                "height": h,
            }));
        }
        side = side.min(w.max(h)) * 3 / 4;
    }
}
