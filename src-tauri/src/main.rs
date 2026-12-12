#![cfg_attr(windows, windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("--install-runtime") {
        std::process::exit(dnd_module_studio_lib::install_runtime_from_cli(&args[1..]));
    }
    if args.first().map(String::as_str) == Some("--start-extended-job") {
        std::process::exit(dnd_module_studio_lib::start_extended_job_from_cli());
    }
    if args.first().map(String::as_str) == Some("--extended-job-status") {
        std::process::exit(dnd_module_studio_lib::extended_job_status_from_cli());
    }
    if args.first().map(String::as_str) == Some("--extended-job-worker") {
        std::process::exit(dnd_module_studio_lib::extended_job_worker_from_cli(
            &args[1..],
        ));
    }
    if args.first().map(String::as_str) == Some("--select-runtime") {
        std::process::exit(dnd_module_studio_lib::select_runtime_from_cli(&args[1..]));
    }
    if args.first().map(String::as_str) == Some("--get-runtime-selection") {
        std::process::exit(dnd_module_studio_lib::get_runtime_selection_from_cli());
    }
    if args.first().map(String::as_str) == Some("--compile-latex") {
        std::process::exit(dnd_module_studio_lib::compile_latex_from_cli(&args[1..]));
    }
    dnd_module_studio_lib::run();
}
