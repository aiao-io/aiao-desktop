/**
 * 不能共享的应用（D-36）：终端等于开放命令行，系统设置能改授权，密码管理软件会露出密码，Mica 自己能改这份名单。
 * 名单用来减少误操作，不是系统隔离：选了自带终端的编辑器，对方就能看到里面的命令行。
 * 名单只能收录已知的软件，不可能齐全；界面和说明书都要这样写，不能写成「终端都不会列出」。
 */
const DENIED = new Set(
  [
    'com.apple.Terminal',
    'com.googlecode.iterm2',
    'com.github.wez.wezterm',
    'com.mitchellh.ghostty',
    'net.kovidgoyal.kitty',
    'org.alacritty',
    'io.alacritty',
    'dev.warp.Warp-Stable',
    'dev.warp.Warp-Preview',
    'co.zeit.hyper',
    'org.tabby',
    'com.raphaelamorim.rio',
    'dev.commandline.waveterm',
    'com.termius-dmg.mac',
    'com.termius.mac',
    'com.cmuxterm.app',
    'com.vandyke.SecureCRT',
    'com.emtec.zoc7',
    'com.emtec.zoc9',
    'com.lemonmojo.RoyalTSX.App',
    'com.apple.systempreferences',
    'com.apple.SecurityAgent',
    'com.apple.loginwindow',
    'com.apple.Passwords',
    'com.apple.keychainaccess',
    'com.1password.1password',
    'com.agilebits.onepassword7',
    'com.agilebits.onepassword-osx',
    'com.bitwarden.desktop',
    'com.lastpass.LastPass',
    'com.lastpass.lastpassmacdesktop',
    'com.dashlane.Dashlane',
    'com.dashlane.dashlanephonefinal',
    'org.keepassxc.keepassxc',
    'com.hicknhacksoftware.MacPass',
    'com.markmcguill.strongbox.mac',
    'in.sinew.Enpass-Desktop',
    'com.callpod.keepermac.lite',
    'com.keepersecurity.passwordmanager',
    'com.outercorner.Secrets',
    'com.nordsec.nordpass',
    'me.proton.pass.electron',
    'io.aiao.gateway'
  ].map(id => id.toLowerCase())
);

/** 应用能否共享。macOS 的应用标识不分大小写，没有标识的程序一律不能共享。 */
export function shareable(app) {
  return typeof app === 'string' && app.length > 0 && !DENIED.has(app.toLowerCase());
}
