//! Chromium's own debugging channel, the one place it adds an extension while
//! running. The pipe form, not a port: no other program can reach it.
//!
//! Chromium reads commands from descriptor 3 and answers on 4, and neither
//! number can be chosen, so `reserve` takes both before anything else opens a
//! file.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Write};
use std::os::fd::{FromRawFd, RawFd};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::oneshot;

const COMMANDS: RawFd = 3;
const ANSWERS: RawFd = 4;
/// Installing a large extension reads all of it.
const PATIENCE: Duration = Duration::from_secs(60);

/// Commands Chromium has yet to read, past which it is taken for stuck.
const WAITING: usize = 256;

/// Our ends, until `listen` takes them.
static ENDS: OnceLock<Mutex<Option<(File, File)>>> = OnceLock::new();
static COMMANDS_OUT: OnceLock<SyncSender<Vec<u8>>> = OnceLock::new();
static OPEN: Mutex<Option<HashMap<u64, oneshot::Sender<Value>>>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);

/// Takes descriptors 3 and 4. Call first thing in `main`. Where this process has
/// already opened something on them, extensions are off for this run.
pub fn reserve() {
    if let Some(ends) = take(COMMANDS, ANSWERS) {
        let _ = ENDS.set(Mutex::new(Some(ends)));
    }
}

/// Puts Chromium's ends on `commands` and `answers` and hands back ours. Every
/// one closes on exec, so no program Carbon starts inherits them.
fn take(commands: RawFd, answers: RawFd) -> Option<(File, File)> {
    unsafe {
        // Up out of the way, or one lands on a number the other needs.
        let above = commands.max(answers) + 1;
        for fd in [commands, answers] {
            match libc::fcntl(fd, libc::F_GETFD) {
                -1 => {}
                // Closing on exec, so opened since ours: somebody here uses it.
                flags if flags & libc::FD_CLOEXEC != 0 => return None,
                // Leaked by whatever started Carbon. Kept open, since closing
                // it could tell that program Carbon has quit.
                _ => {
                    if libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, above) == -1 {
                        return None;
                    }
                    libc::close(fd);
                }
            }
        }
        let pair = || {
            let mut ends = [0; 2];
            if libc::pipe(ends.as_mut_ptr()) != 0 {
                return None;
            }
            let moved = ends.map(|fd| libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, above));
            for fd in ends {
                libc::close(fd);
            }
            (!moved.contains(&-1)).then_some(moved)
        };
        let ([read, ours], [answered, write]) = (pair()?, pair()?);
        for (from, to) in [(read, commands), (write, answers)] {
            if libc::dup2(from, to) == -1 {
                return None;
            }
            libc::close(from);
            if libc::fcntl(to, libc::F_SETFD, libc::FD_CLOEXEC) == -1 {
                return None;
            }
        }
        Some((File::from_raw_fd(ours), File::from_raw_fd(answered)))
    }
}

/// Whether Chromium may be told to use the pipe. Told to with nothing there,
/// it quits.
pub fn reserved() -> bool {
    ENDS.get().is_some()
}

/// Starts listening, once Chromium is up. `heard` gets what it says unasked.
pub fn listen(heard: impl Fn(Value) + Send + 'static) {
    let Some((commands, answers)) = ENDS.get().and_then(|ends| ends.lock().unwrap().take()) else { return };
    let _ = COMMANDS_OUT.set(writer(commands));
    *OPEN.lock().unwrap() = Some(HashMap::new());
    let run = move || {
        for message in BufReader::new(answers).split(0) {
            let Some(message) = message.ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()) else { break };
            match message["id"].as_u64() {
                Some(id) => {
                    let waiting = OPEN.lock().unwrap().as_mut().and_then(|open| open.remove(&id));
                    if let Some(waiting) = waiting {
                        let _ = waiting.send(message);
                    }
                }
                None => heard(message),
            }
        }
        // Everyone still waiting hears that nobody will answer.
        *OPEN.lock().unwrap() = None;
    };
    std::thread::Builder::new().name("cef-pipe".into()).spawn(run).expect("cef pipe thread");
}

/// An asked question, forgotten when its asker is done with it or gone.
struct Asked(u64);

impl Drop for Asked {
    fn drop(&mut self) {
        if let Some(open) = OPEN.lock().unwrap().as_mut() {
            open.remove(&self.0);
        }
    }
}

/// Asks Chromium one thing, of `session` where the target is not the browser.
pub async fn ask(method: &str, params: Value, session: Option<&str>) -> Result<Value, String> {
    let commands = COMMANDS_OUT.get().ok_or("Chromium isn’t running.")?;
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = oneshot::channel();
    OPEN.lock().unwrap().as_mut().ok_or("Chromium isn’t running.")?.insert(id, tx);
    let _asked = Asked(id);
    let mut message = json!({ "id": id, "method": method, "params": params });
    if let Some(session) = session {
        message["sessionId"] = json!(session);
    }
    let mut bytes = message.to_string().into_bytes();
    bytes.push(0);
    commands.try_send(bytes).map_err(|_| "Chromium stopped answering.")?;
    let answer = tokio::time::timeout(PATIENCE, rx).await.map_err(|_| "Chromium took too long to answer.")?;
    let mut answer = answer.map_err(|_| "Chromium stopped answering.")?;
    match answer["error"]["message"].as_str() {
        Some(error) => Err(error.to_owned()),
        None => Ok(answer["result"].take()),
    }
}

/// Writes on a thread of its own: a Chromium that stopped reading fills the
/// pipe, and the write then waits for as long as that lasts.
fn writer(mut commands: File) -> SyncSender<Vec<u8>> {
    let (tx, rx) = sync_channel::<Vec<u8>>(WAITING);
    let run = move || {
        for bytes in rx {
            if commands.write_all(&bytes).is_err() {
                break;
            }
        }
    };
    std::thread::Builder::new().name("cef-pipe-out".into()).spawn(run).expect("cef pipe thread");
    tx
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::os::fd::AsRawFd;

    #[test]
    fn each_end_lands_on_its_number_and_no_child_gets_one() {
        // Not 3 and 4, which the test runner has long since used.
        let (commands, answers) = (200, 201);
        let (mut ours, mut answered) = take(commands, answers).expect("free");
        for fd in [commands, answers] {
            assert_eq!(unsafe { libc::fcntl(fd, libc::F_GETFD) }, libc::FD_CLOEXEC);
        }
        assert!(take(commands, answers).is_none(), "ours already");

        let (mut theirs, mut reply) = unsafe { (File::from_raw_fd(commands), File::from_raw_fd(answers)) };
        ours.write_all(b"hi").unwrap();
        reply.write_all(b"yo").unwrap();
        let mut two = [0; 2];
        theirs.read_exact(&mut two).unwrap();
        assert_eq!(&two, b"hi");
        answered.read_exact(&mut two).unwrap();
        assert_eq!(&two, b"yo");
    }

    #[test]
    fn a_reader_that_stopped_holds_nobody_up() {
        let (_unread, end) = std::io::pipe().unwrap();
        let out = writer(File::from(std::os::fd::OwnedFd::from(end)));
        let began = std::time::Instant::now();
        // More than the pipe and the queue hold between them.
        let refused = (0..WAITING * 2).any(|_| out.try_send(vec![0; 64 << 10]).is_err());
        assert!(refused && began.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn a_descriptor_leaked_by_the_parent_is_moved_and_stays_open() {
        let (commands, answers) = (210, 211);
        let (mut reader, writer) = std::io::pipe().unwrap();
        // `dup2` leaves it open across exec, as an inherited one is.
        assert_eq!(unsafe { libc::dup2(writer.as_raw_fd(), commands) }, commands);
        drop(writer);
        let ends = take(commands, answers).expect("moved aside");
        let flags = unsafe { libc::fcntl(reader.as_raw_fd(), libc::F_SETFL, libc::O_NONBLOCK) };
        assert_eq!(flags, 0);
        let read = reader.read(&mut [0; 1]);
        assert_eq!(read.unwrap_err().kind(), std::io::ErrorKind::WouldBlock, "its writer is still open");
        drop(ends);
        unsafe {
            libc::close(commands);
            libc::close(answers);
        }
    }
}
