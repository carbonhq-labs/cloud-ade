use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use sysinfo::{Disk, DiskRefreshKind, Disks, MemoryRefreshKind, System};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Reading {
    cores: usize,
    cpu: Option<f64>,
    memory: [u64; 2],
    disk: Option<[u64; 2]>,
    bytes_per_second: Option<[f64; 2]>,
    server: Option<Group>,
    children: Group,
}

#[derive(Default, Serialize)]
struct Group {
    count: usize,
    cpu: Option<f64>,
    memory: u64,
}

struct Process {
    started: u64,
    cpu_seconds: f64,
    memory: u64,
}

type Processes = HashMap<u32, Process>;

struct Baseline {
    at: Instant,
    io: Option<[u64; 2]>,
    processes: Processes,
}

struct Monitor {
    system: System,
    disk: Option<Disk>,
    previous: Option<Baseline>,
}

/// Only the desktop host can request a sample. No worker runs between calls.
pub(crate) async fn sample(reset: bool) -> Option<Reading> {
    static MONITOR: Mutex<Option<Monitor>> = Mutex::new(None);
    tokio::task::spawn_blocking(move || {
        let mut slot = MONITOR.lock().ok()?;
        if slot.is_none() {
            *slot = Some(Monitor {
                system: System::new().ok()?,
                disk: system_disk(),
                previous: None,
            });
        }
        slot.as_mut()?.read(reset)
    })
    .await
    .ok()?
}

fn system_disk() -> Option<Disk> {
    #[cfg(windows)]
    let root = std::path::PathBuf::from(std::env::var_os("SystemDrive")?).join(r"\");
    #[cfg(not(windows))]
    let root = std::path::Path::new("/");
    let disks =
        Disks::new_with_refreshed_list_specifics(DiskRefreshKind::nothing().with_storage()).ok()?;
    Vec::from(disks)
        .into_iter()
        .find(|disk| disk.mount_point() == root)
}

impl Monitor {
    fn read(&mut self, reset: bool) -> Option<Reading> {
        self.system
            .refresh_memory_specifics(MemoryRefreshKind::nothing().with_ram());
        self.system.refresh_cpu_usage();
        let cores = self.system.cpus().len();
        let ram = self.system.total_memory();
        if cores == 0 || ram == 0 {
            return None;
        }
        let disk = self.disk.as_mut().filter(|disk| disk.total_space() > 0);
        let mut io = None;
        let disk = disk.and_then(|disk| {
            if !disk.refresh_specifics(DiskRefreshKind::nothing().with_storage().with_io_usage()) {
                return None;
            }
            let stats = disk.usage();
            let bytes = [stats.total_read_bytes, stats.total_written_bytes];
            io = (bytes != [0, 0]).then_some(bytes);
            Some([disk.available_space(), disk.total_space()])
        });
        let current = Baseline {
            at: Instant::now(),
            io,
            processes: processes(),
        };
        let previous = self.previous.as_ref().filter(|old| {
            let gap = current.at.duration_since(old.at);
            !reset && (sysinfo::MINIMUM_CPU_UPDATE_INTERVAL..=Duration::from_secs(6)).contains(&gap)
        });
        let (server, children) = current.groups(previous, cores);
        let reading = Reading {
            cores,
            cpu: previous.map(|_| (self.system.global_cpu_usage() as f64 / 100.).clamp(0., 1.)),
            memory: [self.system.used_memory(), ram],
            disk,
            bytes_per_second: previous.and_then(|old| current.rates(old)),
            server,
            children,
        };
        self.previous = Some(current);
        Some(reading)
    }
}

impl Baseline {
    fn rates(&self, old: &Self) -> Option<[f64; 2]> {
        let elapsed = self.at.duration_since(old.at).as_secs_f64();
        let [read, written] = self.io?;
        let [r, w] = old.io?;
        Some([
            read.checked_sub(r)? as f64 / elapsed,
            written.checked_sub(w)? as f64 / elapsed,
        ])
    }

    /// Normalize process time to whole-machine CPU. A recycled PID has no baseline.
    fn groups(&self, previous: Option<&Self>, cores: usize) -> (Option<Group>, Group) {
        let mut server = None;
        let mut children = Group::default();
        for (&pid, process) in &self.processes {
            let group = if pid == std::process::id() {
                server.get_or_insert_with(Group::default)
            } else {
                &mut children
            };
            group.count += 1;
            group.memory += process.memory;
            if let Some(old) = previous {
                if let Some(before) = old
                    .processes
                    .get(&pid)
                    .filter(|p| p.started == process.started)
                {
                    let elapsed = self.at.duration_since(old.at).as_secs_f64();
                    let delta = (process.cpu_seconds - before.cpu_seconds).max(0.);
                    *group.cpu.get_or_insert(0.) += delta / elapsed / cores as f64;
                }
            }
        }
        (server, children)
    }
}

// Read only resource counters. On macOS a general process refresh also reads argv and the environment.
#[cfg(target_os = "macos")]
fn processes() -> Processes {
    let mut scale = mach2::mach_time::mach_timebase_info { numer: 0, denom: 0 };
    if unsafe { mach2::mach_time::mach_timebase_info(&mut scale) } != 0 || scale.denom == 0 {
        return Processes::new();
    }
    let seconds = scale.numer as f64 / scale.denom as f64 / 1e9;
    let mut found = Processes::new();
    let mut stack = vec![std::process::id()];
    let mut children = vec![0u32; 32];
    while let Some(pid) = stack.pop() {
        if found.contains_key(&pid) {
            continue;
        }
        let mut usage: libc::rusage_info_v2 = unsafe { std::mem::zeroed() };
        // SAFETY: RUSAGE_INFO_V2 selects this exact output layout.
        if unsafe {
            libc::proc_pid_rusage(pid as i32, libc::RUSAGE_INFO_V2, (&raw mut usage).cast())
        } != 0
        {
            continue;
        }
        found.insert(
            pid,
            Process {
                started: usage.ri_proc_start_abstime,
                cpu_seconds: (usage.ri_user_time + usage.ri_system_time) as f64 * seconds,
                memory: usage.ri_resident_size,
            },
        );
        loop {
            // The input size is bytes, but the result is a count of PIDs.
            let count = unsafe {
                libc::proc_listchildpids(
                    pid as i32,
                    children.as_mut_ptr().cast(),
                    std::mem::size_of_val(children.as_slice()) as i32,
                )
            }
            .max(0) as usize;
            if count < children.len() {
                stack.extend_from_slice(&children[..count]);
                break;
            }
            children.resize(children.len() * 2, 0);
        }
    }
    found
}

#[cfg(not(target_os = "macos"))]
fn processes() -> Processes {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate};
    let Ok(mut system) = System::new() else {
        return Processes::new();
    };
    let pids: Vec<_> = crate::local_servers::descendants(std::process::id())
        .into_iter()
        .map(Pid::from_u32)
        .collect();
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&pids),
        true,
        ProcessRefreshKind::nothing()
            .without_tasks()
            .with_memory()
            .with_cpu(),
    );
    system
        .processes()
        .iter()
        .map(|(pid, p)| {
            (
                pid.as_u32(),
                Process {
                    started: p.start_time(),
                    cpu_seconds: p.accumulated_cpu_time() as f64 / 1000.,
                    memory: p.memory(),
                },
            )
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rates_exclude_reused_pids_and_reset_disk_counters() {
        let start = Instant::now();
        let server = std::process::id();
        let snapshot = |seconds, io, times: [(u32, u64, f64); 3]| Baseline {
            at: start + Duration::from_secs(seconds),
            io: Some(io),
            processes: times
                .into_iter()
                .map(|(pid, started, cpu_seconds)| {
                    (
                        pid,
                        Process {
                            started,
                            cpu_seconds,
                            memory: 100,
                        },
                    )
                })
                .collect(),
        };
        let old = snapshot(
            0,
            [100, 200],
            [(server, 1, 0.), (server + 1, 2, 1.), (server + 2, 3, 0.)],
        );
        let now = snapshot(
            2,
            [300, 240],
            [(server, 1, 1.), (server + 1, 2, 1.5), (server + 2, 4, 5.)],
        );
        assert_eq!(now.rates(&old), Some([100., 20.]));
        let (root, children) = now.groups(Some(&old), 4);
        assert_eq!(root.unwrap().cpu, Some(0.125));
        assert_eq!(children.cpu, Some(0.0625));
        assert_eq!((children.count, children.memory), (2, 200));
        assert!(now.groups(None, 4).1.cpu.is_none());
        let reset = Baseline {
            io: Some([10, 500]),
            ..now
        };
        assert!(reset.rates(&old).is_none());
    }

    #[tokio::test]
    async fn live_sample_only_exposes_numeric_totals() {
        let reading = sample(true).await.unwrap();
        assert!(reading.cores > 0 && reading.memory[1] > 0);
        assert!(reading.cpu.is_none() && reading.bytes_per_second.is_none());
        assert!(reading.server.as_ref().is_some_and(|s| s.memory > 0));
        fn numeric(value: &serde_json::Value) -> bool {
            match value {
                serde_json::Value::Object(o) => o.values().all(numeric),
                serde_json::Value::Array(a) => a.iter().all(numeric),
                v => v.is_number() || v.is_null(),
            }
        }
        assert!(numeric(&serde_json::to_value(reading).unwrap()));
    }
}
