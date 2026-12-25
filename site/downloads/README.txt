Cyber-Scout downloads. Install notes: client/README.md and deploy/README.md in the source.

One-line server install (works where <this site> is reachable; downloads the code and the model from it):
  Linux / macOS:        curl -fsSL <this site>/downloads/get.sh | bash
  Windows (PowerShell): irm <this site>/downloads/get.ps1 | iex

One-line Client install (installs, starts at login, opens it):
  macOS / Linux:        curl -fsSL <this site>/downloads/get-client.sh | bash
  Windows (PowerShell): irm <this site>/downloads/get-client.ps1 | iex

  cyberscout-client-windows-x64.exe   Cyber-Scout Client, Windows 10/11 x64 (unsigned: the browser may ask to Keep it; SmartScreen > More info > Run anyway)
  cyberscout-client-macos-arm64       Cyber-Scout Client, macOS Apple silicon (unsigned: see macOS below)
  cyberscout-client-macos-x64         Cyber-Scout Client, macOS Intel (unsigned: see macOS below)
  cyberscout-client-linux-x64         Cyber-Scout Client, Linux x86_64 (chmod +x, then run it)
  cyberscout-android.apk              Android app (debug-signed: allow this source; Play Protect > More details > Install anyway)
  install.sh                          server installer, Linux and macOS
  install.ps1                         server installer, Windows
  get.sh                              one-line server install, Linux and macOS (checks the installer and code SHA-256)
  get.ps1                             one-line server install, Windows (checks the installer and code SHA-256)
  get-client.sh                       one-line Client install, macOS and Linux (checks the build's SHA-256; starts at login)
  get-client.ps1                      one-line Client install, Windows (checks the build's SHA-256; starts at sign-in)
  robot.onnx                          the robot detector model (the installers download it with --model / -Model)
  cyberscout-src.tar.gz               the source code at this version
  SHA256SUMS                          SHA-256 of the files above

macOS Client by hand (the one-liner above skips all of this): in Terminal (Intel Macs: -x64, not -arm64):
  cd ~/Downloads
  xattr -d com.apple.quarantine cyberscout-client-macos-arm64
  chmod +x cyberscout-client-macos-arm64
  ./cyberscout-client-macos-arm64
If macOS still blocks it: System Settings > Privacy & Security > Open Anyway (right-click > Open no longer
does this on macOS 15).

Help with tracking (in the Client: Start helping; or an admin: Machines > Add a machine): needs an NVIDIA GPU
(Windows / Linux; GTX 16xx / RTX 20xx or newer, driver 580+) or Apple silicon (macOS 14+). The first start
downloads its runtime once: about 1.8 GB for NVIDIA, 0.25 GB on a Mac. Any other computer can help too, with
Recording only (it records the stream and sends the server a clip of every match).

download.html links to exactly these names; SHA256SUMS has their checksums.
