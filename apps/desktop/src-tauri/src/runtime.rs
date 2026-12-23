//! The Tokio runtime both binaries start on.

/// The main thread's size on every platform. Tokio's default of 2MB is about
/// what one `send_msg` takes in an unoptimized build, since `dispatch_core`
/// holds every command's future in one frame that grows with each command, and
/// going over aborts the server (#135). Only the pages touched cost memory.
const WORKER_STACK: usize = 8 << 20;

/// What `#[tokio::main]` builds, with room on the workers' stacks.
pub fn build() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_stack_size(WORKER_STACK)
        .build()
        .expect("could not start the async runtime")
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_worker_holds_more_than_tokios_default_stack() {
        let sum = super::build().block_on(async {
            tokio::spawn(async {
                // An unoptimized build copies this once, so it takes 6MB there.
                let frame = std::hint::black_box([1u8; 3 << 20]);
                frame.iter().map(|b| *b as usize).sum::<usize>()
            })
            .await
        });
        assert_eq!(sum.unwrap(), 3 << 20);
    }
}
