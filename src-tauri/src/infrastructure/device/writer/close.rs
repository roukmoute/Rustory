//! On Linux, closing a writable file on a FAT volume mounted with
//! `flush` can block for ~100 ms even after a successful sync_all.
//! Only the close is overlapped. Writes, checksums and sync_all remain
//! serialized in the thread holding the mount lock.

use std::{sync::mpsc::sync_channel, thread};

const MAX_CLOSERS: usize = 8;

/// The rendezvous channels have zero capacity: at most one handle per
/// worker is outstanding. The scope drains them even on an early return,
/// before the staging directory can be promoted or removed.
pub(super) fn with_closers<T: Send, R>(
    file_count: usize,
    copy: impl FnOnce(&mut dyn FnMut(T)) -> R,
) -> R {
    thread::scope(|scope| {
        let mut senders = Vec::new();
        for _ in 0..file_count.min(MAX_CLOSERS) {
            let (send, receive) = sync_channel::<T>(0);
            let worker = thread::Builder::new()
                .name("flam-close".into())
                .spawn_scoped(scope, move || receive.into_iter().for_each(drop));
            if worker.is_err() {
                // Resource pressure: use fewer workers or close inline.
                break;
            }
            senders.push(send);
        }
        let mut next = 0;
        copy(&mut |file| {
            if let Some(worker) = senders.get(next) {
                // If the worker went away the SendError owns the file
                // and dropping it here closes it synchronously.
                let _ = worker.send(file);
                next = (next + 1) % senders.len();
            }
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    struct Tracked<'a>(&'a AtomicUsize);

    impl Drop for Tracked<'_> {
        fn drop(&mut self) {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }

    #[test]
    fn a_long_manifest_reuses_a_bounded_set_of_workers() {
        struct RecordThread<'a>(&'a Mutex<HashSet<thread::ThreadId>>);
        impl Drop for RecordThread<'_> {
            fn drop(&mut self) {
                self.0.lock().unwrap().insert(thread::current().id());
            }
        }

        let threads = Mutex::new(HashSet::new());
        with_closers(100, |close| {
            for _ in 0..100 {
                close(RecordThread(&threads));
            }
        });
        let threads = threads.into_inner().unwrap();
        assert!(!threads.contains(&thread::current().id()));
        assert!((1..=MAX_CLOSERS).contains(&threads.len()));
    }

    #[test]
    fn all_handles_are_closed_before_return_including_on_copy_failure() {
        for worker_count in [0, 1, MAX_CLOSERS, 1000] {
            for fail in [false, true] {
                let closed = AtomicUsize::new(0);
                let result = with_closers(worker_count, |close| {
                    for i in 0..37 {
                        close(Tracked(&closed));
                        if fail && i == 12 {
                            return Err("interrupted");
                        }
                    }
                    Ok(())
                });
                assert_eq!(result.is_err(), fail);
                assert_eq!(closed.load(Ordering::SeqCst), if fail { 13 } else { 37 });
            }
        }
    }
}
