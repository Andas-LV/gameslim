//! Times compression with different worker counts: cargo run --release --example bench -- <folder>

use std::{env, path::PathBuf, sync::atomic::AtomicBool, time::Instant};

use gameslim_engine::*;

fn main() {
    let path = PathBuf::from(env::args().nth(1).expect("folder"));
    let (game, go) = (Target { path: &path, build_id: None }, AtomicBool::new(false));
    let t = Instant::now();
    let a = analyze(&game, &|_| {}, &go).expect("analyze");
    println!(
        "analyze {:.1?}: {} files, {} MB, estimates {:?} MB",
        t.elapsed(),
        a.files,
        a.logical >> 20,
        a.estimates.values().map(|e| e >> 20).collect::<Vec<_>>()
    );
    for mode in a.support.modes {
        for workers in [1, 3, 6, 12] {
            let t = Instant::now();
            let run = process(&game, Some(mode), Some(workers), &|_| {}, &go).expect("compress");
            let packed = t.elapsed();
            let t = Instant::now();
            process(&game, None, Some(workers), &|_| {}, &go).expect("restore");
            println!("{mode:?} x{workers}: compress {packed:.1?}, restore {:.1?}, {} MB after, {} failed", t.elapsed(), run.after >> 20, run.failed);
        }
    }
}
