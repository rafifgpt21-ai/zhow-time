fn main() {
    let proto = "../../schemas/engine-protocol-v1.proto";
    let protoc = protoc_bin_vendored::protoc_bin_path().expect("vendored protoc is available");

    // SAFETY: Cargo build scripts run in their own process and this variable is
    // set before prost-build launches protoc or any worker threads.
    unsafe {
        std::env::set_var("PROTOC", protoc);
    }

    let mut config = prost_build::Config::new();
    config.boxed(".zhow.v1.Envelope.payload.snapshot");
    config
        .compile_protos(&[proto], &["../../schemas"])
        .expect("engine protocol compiles");

    println!("cargo:rerun-if-changed={proto}");
}
