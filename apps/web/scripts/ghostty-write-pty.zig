extern "env" fn write_pty_cb(terminal: u32, userdata: u32, data: u32, len: u32) void;

export fn ghostty_write_pty(terminal: u32, userdata: u32, data: u32, len: u32) void {
    write_pty_cb(terminal, userdata, data, len);
}
