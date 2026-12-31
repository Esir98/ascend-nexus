use std::{env, fs, path::PathBuf, process::Command};

// Rasterize the faceted Nexus cube directly at each Windows icon size.
fn icon(size: usize) -> Vec<u8> {
    let mut image = Vec::new();
    for n in [
        40,
        size as u32,
        size as u32 * 2,
        32 << 16 | 1,
        0,
        0,
        0,
        0,
        0,
        0,
    ] {
        image.extend(n.to_le_bytes());
    }
    let stride = size.div_ceil(32) * 4;
    let mut mask = vec![0u8; stride * size];
    for row in 0..size {
        for col in 0..size {
            let mut sum = [0u32; 4];
            for v in 0..4 {
                for u in 0..4 {
                    let coord = |x: usize| (x as f32 + 0.5) / (size as f32 * 2.) - 1.;
                    let x = coord(col * 4 + u);
                    let y = -coord(row * 4 + v);
                    let a = x.abs();
                    let edge = y - 0.53 * a;
                    let top = y + 0.53 * a;
                    if a > 0.9 || top > 0.99 || edge < -0.99 {
                        continue;
                    }
                    let [r, g, b] = if edge < -0.17 {
                        if top < -0.5 {
                            [73, 220, 255]
                        } else {
                            [29, 141, 255]
                        }
                    } else if (edge + 0.09).abs() < 0.078 || (a < 0.066 && y > 0.) {
                        [8, 32, 77]
                    } else if x < 0. {
                        [56, 170, 255]
                    } else {
                        [43, 95, 247]
                    };
                    sum[0] += b;
                    sum[1] += g;
                    sum[2] += r;
                    sum[3] += 255;
                }
            }
            if sum[3] == 0 {
                mask[row * stride + col / 8] |= 128 >> (col % 8);
            }
            image.extend(sum.map(|x| (x / 16) as u8));
        }
    }
    image.extend(mask);
    image
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if env::var("CARGO_CFG_TARGET_OS").unwrap() != "windows" {
        return;
    }
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
    let mut bytes = vec![0, 0, 1, 0, sizes.len() as u8, 0];
    let mut pixels = Vec::new();
    for size in sizes {
        let data = icon(size);
        bytes.extend([size as u8, size as u8, 0, 0, 1, 0, 32, 0]);
        bytes.extend((data.len() as u32).to_le_bytes());
        bytes.extend(((6 + 16 * sizes.len() + pixels.len()) as u32).to_le_bytes());
        pixels.extend(data);
    }
    bytes.extend(pixels);
    fs::write(out.join("nexus.ico"), bytes).unwrap();
    fs::write(out.join("nexus.rc"), "101 ICON \"nexus.ico\"\n").unwrap();
    let msvc = env::var("CARGO_CFG_TARGET_ENV").unwrap() == "msvc";
    let file = if msvc { "nexus.res" } else { "nexus.o" };
    let mut tool = if msvc {
        Command::new("rc")
    } else {
        Command::new("windres")
    };
    if msvc {
        tool.args(["/nologo", "nexus.rc"]);
    } else {
        tool.args(["-i", "nexus.rc", "-O", "coff", "-o", file]);
    }
    assert!(tool
        .current_dir(&out)
        .status()
        .expect("Windows resource compiler")
        .success());
    println!("cargo:rustc-link-arg={}", out.join(file).display());
}
