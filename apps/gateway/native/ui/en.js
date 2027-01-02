/** 界面、宿主和服务里每一句中文的英文；`test/text.spec.mjs` 核对有没有漏。 */
export const en = {
  /* 通用 */
  /* 连接几个名称：「甲」「乙」、甲、乙 */
  '」「': '”, “',
  '、': ', ',
  '；': '; ',
  取消: 'Cancel',
  移除: 'Remove',
  重试: 'Try Again',
  关闭提示: 'Dismiss',
  完成: 'Done',

  /* 外框和准备 */
  'Mica 的页面': 'Mica pages',
  远程文件夹: 'Remote Folders',
  远程窗口: 'Remote Window',
  远程终端: 'Remote Terminal',
  配对: 'Pairing',
  设置: 'Settings',
  局域网: 'LAN Access',
  外网访问: 'Outside Access',
  帮助: 'Help',
  /* 导航上，开着的那一页旁边 */
  开: 'On',
  正在准备: 'Getting ready',
  正在启动: 'Starting',
  服务运行中: 'Service running',
  服务已停止: 'Service stopped',
  启动服务: 'Start Service',
  停止服务: 'Stop Service',
  'Aiao Desktop 安装版': 'Aiao Desktop app',
  '{0} 已连接': '{0} connected',
  没有桌面连接: 'No desktop connected',
  准备运行环境: 'Preparing Mica',
  '正在检查这台 Mac 上的 Node.js…': 'Looking for Node.js on this Mac…',
  运行环境下载进度: 'Download progress',
  '只下载缺少的组件，校验通过后保存在这台 Mac 上。准备期间请保持 Mica 打开。':
    'Only missing components are downloaded. They are verified, then kept on this Mac. Keep Mica open until this finishes.',
  '正在校验并安装 {0}…': 'Verifying and installing {0}…',
  '正在从 {0} 下载 {1}…': 'Downloading {1} from {0}…',
  '无法读取设置，请重试。': 'Couldn’t read the settings. Try again.',
  本机: 'on this Mac',
  缓存: 'cached',
  已下载: 'downloaded',
  'Node.js：{0}{1}': 'Node.js: {0}{1}',

  /* 远程文件夹 */
  '在网页桌面的「网络」里使用这台 Mac 上的文件夹。': 'Use folders on this Mac from Network in the web desktop.',
  '添加文件夹…': 'Add Folder…',
  还没有共享文件夹: 'No shared folders yet',
  '配对过的桌面只看得到你添加在这里的文件夹。新添加的都是只读，需要时再改。':
    'Paired desktops see only the folders you add here. New folders start as read-only. You can change that later.',
  共享的文件夹: 'Shared folders',
  '把文件夹从「访达」拖进这个窗口，也能添加。': 'You can also drag folders from Finder into this window.',
  '对方能做什么？': 'What can paired desktops do?',
  '只读时能浏览、搜索和下载。可读写时还能保存、上传、改名、移动和删除，也能初始化 Git、提交、推送和拉取，不会每次都来问你。':
    'With read-only access they can browse, search and download. With read and write access they can also save, upload, rename, move and delete files, and initialize Git, commit, push and pull. Mica doesn’t ask you each time.',
  '密钥文件只显示名字，不能打开；指向文件夹外面的链接打不开。改权限和移除当场生效。移除只是不再共享，不会删除这台 Mac 上的文件。':
    'Key and credential files show only their names and can’t be opened. Links that point outside the folder don’t open. Changing access or removing a folder takes effect right away. Removing a folder only stops sharing it. The files stay on this Mac.',
  '正在检查能不能访问。如果 macOS 弹出询问，请在那里选择。':
    'Checking access. If macOS asks for permission, answer there.',
  '找不到这个文件夹：可能被移走、改名，或所在的磁盘没有连接。桌面现在看不到它。':
    'This folder can’t be found. It may have been moved or renamed, or its disk isn’t connected. Desktops can’t see it now.',
  '这里现在不是文件夹。桌面现在看不到它。': 'This is no longer a folder. Desktops can’t see it now.',
  '这个位置现在不能共享。桌面看不到它。': 'This location can’t be shared now. Desktops can’t see it.',
  '缺少 macOS「文件与文件夹」授权，桌面现在看不到它。请在「系统设置 → 隐私与安全性 → 文件与文件夹」里允许 Mica 访问。':
    'macOS hasn’t given Mica access to this folder, so desktops can’t see it now. Allow Mica in System Settings → Privacy & Security → Files & Folders.',
  '你的账户不能读取这个文件夹，桌面现在看不到它。请在「访达」的「显示简介」里检查权限。':
    'Your account can’t read this folder, so desktops can’t see it now. Check its permissions in Finder → Get Info.',
  只读: 'Read Only',
  可读写: 'Read and Write',
  '「{0}」已改为只读。': '“{0}” is now read-only.',
  '改名…': 'Rename…',
  打开系统设置: 'Open System Settings',
  '不再共享「{0}」。文件还在这台 Mac 上。': 'Stopped sharing “{0}”. The files are still on this Mac.',
  '「{0}」的权限': 'Access to “{0}”',
  '给「{0}」改名': 'Rename “{0}”',
  '移除「{0}」': 'Remove “{0}”',
  '没有添加{0}。': 'Not added: {0}.',
  '「{0}」：{1}': '“{0}” ({1})',
  '已共享「{0}」，桌面现在只能看。': 'Now sharing “{0}”. Desktops can only view files.',
  '允许修改「{0}」里的文件？': 'Allow changes to files in “{0}”?',
  '对方能修改和删除里面的文件，包括这个文件夹里将来会运行的代码和脚本，不会每次都来问你。只在你信任已配对的桌面时允许。':
    'Paired desktops will be able to change and delete files here, including code and scripts that may run later. Mica doesn’t ask you each time. Allow this only if you trust the desktops you paired.',
  保持只读: 'Keep Read-Only',
  允许修改: 'Allow Changes',
  '已配对的桌面可以修改「{0}」里的文件。': 'Paired desktops can now change files in “{0}”.',
  改名: 'Rename',
  '只改桌面看到的名称，这台 Mac 上的文件夹不变。':
    'This changes only the name desktops see, not the folder on this Mac.',
  桌面上的名称: 'Name on the desktop',
  不能共享整个磁盘: 'a whole disk can’t be shared',
  '不能共享整个个人文件夹，请选里面的一个文件夹':
    'your whole home folder can’t be shared, so choose a folder inside it',
  '资源库里有其他应用的数据和密码，不能共享': 'the Library holds other apps’ data and passwords, so it can’t be shared',
  系统文件夹不能共享: 'system folders can’t be shared',
  '这里可能放着密钥，不能共享': 'this may hold keys, so it can’t be shared',
  不是文件夹: 'not a folder',
  找不到: 'not found',
  已经共享了: 'already shared',
  '最多共享 32 个文件夹': 'you can share up to 32 folders',
  '应用请到「远程窗口」里添加': 'add apps under Remote Window',
  '这个文件夹已经不在共享名单里。': 'This folder is no longer shared.',
  '名称不能为空，不能有斜杠，最多 100 个字。': 'Enter a name of up to 100 characters without slashes.',
  '已经有同名的共享文件夹。': 'Another shared folder already has this name.',
  '权限无效。': 'That access setting isn’t valid.',
  '无法打开系统设置，请手动前往「隐私与安全性 → 文件与文件夹」。':
    'Couldn’t open System Settings. Go to Privacy & Security → Files & Folders yourself.',

  /* 在访达里打开 */
  '在访达里打开（WebDAV）': 'Open in Finder (WebDAV)',
  '不开网页桌面，也能把上面的文件夹挂载成一个磁盘，权限与上面设的相同。':
    'Mount the folders above as a disk without opening the web desktop. They keep the access you set above.',
  '现在只能从这台 Mac 连接。要从另一台电脑连接，先开启局域网服务。':
    'For now you can connect only from this Mac. To connect from another computer, turn on LAN access first.',
  '打开「局域网」': 'Open LAN Access',
  '同一网络里的电脑都能连接，要先在那台电脑上信任你选的证书。':
    'Any computer on the same network can connect once it trusts the certificate you chose.',
  已开启: 'On',
  服务器地址: 'Server address',
  复制服务器地址: 'Copy server address',
  名称: 'Name',
  密码: 'Password',
  复制密码: 'Copy password',
  复制: 'Copy',
  '在访达里选「前往 → 连接服务器」，填服务器地址，再以注册用户的身份输入名称和密码。知道这些的人不用配对就能访问，请不要发给别人。':
    'In Finder, choose Go → Connect to Server and enter the server address. Then connect as a registered user with this name and password. Anyone who has them gets access without pairing, so don’t share them.',
  开启挂载: 'Turn On',
  更换密码: 'Change Password',
  关闭挂载: 'Turn Off',
  '已复制服务器地址。': 'Server address copied.',
  '已选中服务器地址，请按 ⌘C 复制。': 'Server address selected. Press ⌘C to copy it.',
  '已复制密码。': 'Password copied.',
  '已选中密码，请按 ⌘C 复制。': 'Password selected. Press ⌘C to copy it.',
  '已更换密码。挂载着的磁盘要用新密码重新连接。': 'Password changed. Reconnect any mounted disk with the new password.',
  '已关闭挂载。挂载着的磁盘不能再用。': 'Turned off. Mounted disks no longer work.',

  /* 远程终端 */
  '在网页桌面的终端里，对这台 Mac 运行命令。': 'Run commands on this Mac from the terminal in the web desktop.',
  开启远程终端: 'Turn On Remote Terminal',
  关闭远程终端: 'Turn Off Remote Terminal',
  '已开启 · 只限共享的文件夹': 'On · Shared Folders Only',
  '已开启 · 整台 Mac': 'On · Whole Mac',
  '{0} 正在使用终端。': '{0} is using the terminal.',
  '现在没有人在使用。': 'No one is using it now.',
  对方可以用: 'They can use',
  '整台 Mac': 'Whole Mac',
  '命令能用下面的文件夹，只读的不能改；也能读这台 Mac 上装好的软件和系统设置。你的其他文件打不开。命令能上网，也能连接这台 Mac 上正在运行的其他服务。':
    'Commands can use the folders below; read-only folders can’t be changed. They can also read the software and system settings on this Mac, but not your other files. Commands can use the internet and connect to other services running on this Mac.',
  '对方能像你本人打开终端一样运行任何命令，读取、修改和删除你的全部文件，也能用 macOS 已经给 Mica 的授权。':
    'They can run any command as if you opened a terminal yourself. They can read, change and delete all your files, and use any access macOS has given Mica.',
  终端里能用的文件夹: 'Folders the terminal can use',
  更改共享的文件夹: 'Edit shared folders',
  '还没有共享文件夹，终端里看不到你的文件。到「远程文件夹」里添加，再选只读或可读写。':
    'No shared folders yet, so the terminal can’t see your files. Add folders in Remote Folders, then choose Read Only or Read and Write.',
  '共享的文件夹现在都用不了，到「远程文件夹」里查看原因。':
    'None of the shared folders can be used right now. See why in Remote Folders.',
  '开启后要注意什么？': 'What should I know before turning this on?',
  '开关会记住：重新打开 Mica 后，配对过的桌面可以直接使用，不会每次都来问你。关闭、换成更小的范围、移除或改成只读正在用的文件夹，都会立即结束终端里的命令。整台 Mac 时，对方用 screen 一类的办法转到后台的命令不会跟着结束；要停下它们，可以重新启动这台 Mac。':
    'Mica remembers this setting. After you reopen Mica, paired desktops can use the terminal without asking you each time. Commands in the terminal end right away if you turn this off, choose a smaller scope, or remove a folder in use or make it read-only. With Whole Mac, commands they moved to the background, for example with screen, keep running. To stop them, you can restart this Mac.',
  '只限共享的文件夹时，命令用的是临时的个人文件夹，关闭终端就清空；你的 Git 登录、SSH 密钥和命令行设置不在里面。共享文件夹里的 Git 设置和钩子不能改；共享文件夹和临时的个人文件夹里都不能新建或克隆仓库。':
    'With shared folders only, commands use a temporary home folder that is erased when the terminal closes. Your Git sign-in, SSH keys and shell settings aren’t in it. Git settings and hooks in shared folders can’t be changed. Repositories can’t be created or cloned in shared folders or in the temporary home folder.',
  '共享文件夹里的密钥文件打不开。但 Git 仓库里的内容都能读到，包括以前提交过的密钥和写在远程地址里的令牌。':
    'Key files in shared folders don’t open. Everything in a Git repository can be read, including keys committed in the past and tokens in remote addresses.',
  '对方能修改的文件夹里，将来会运行的代码和脚本也可能被改掉。只在你信任已配对的桌面时开启。':
    'In folders they can change, code and scripts that run later could also be altered. Turn this on only if you trust your paired desktops.',
  '如果 Git 提示有变基没做完，而你没有开始过，不要继续，继续会运行里面的命令。请运行 git rebase --quit，再用 git switch 切回你的分支。':
    'If Git says a rebase is in progress and you didn’t start it, don’t continue it. Continuing runs the commands in it. Run git rebase --quit, then use git switch to go back to your branch.',
  '允许使用整台 Mac？': 'Allow use of the whole Mac?',
  '已配对的桌面能像你本人打开终端一样运行任何命令，读取、修改和删除你的全部文件，包括密码和密钥，不会每次都来问你。只在配对的都是你自己的桌面时允许。':
    'Paired desktops can run any command as if you opened a terminal yourself. They can read, change and delete all your files, including passwords and keys. Mica doesn’t ask you each time. Allow this only if all paired desktops are yours.',
  '允许使用整台 Mac': 'Allow Whole Mac',
  '已关闭远程终端，终端里的命令已经结束。如果用过「整台 Mac」，对方当时转到后台的命令可能还在运行。':
    'Remote Terminal is off and its commands have ended. If you used Whole Mac, commands they moved to the background then may still be running.',

  /* 远程窗口 */
  '在网页桌面里打开这台 Mac 上的应用。': 'Open apps on this Mac in the web desktop.',
  开启远程窗口: 'Turn On Remote Window',
  '先启动服务，才能开启。': 'Start the service before you turn this on.',
  '先在下面添加应用，才能开启。': 'Add an app below before you turn this on.',
  停止共享: 'Stop Sharing',
  未开启: 'Off',
  已停止: 'Stopped',
  '屏幕录制授权已撤销，已停止': 'Stopped because screen recording access was removed',
  '已开启 · 可操作': 'On · View and Control',
  '已开启 · 只看': 'On · View Only',
  '{0} 正在查看「{1}」': '{0} is viewing “{1}”',
  '{0} 正在查看并可操作「{1}」': '{0} is viewing and can control “{1}”',
  '现在没有人在查看。': 'No one is viewing now.',
  对方可以: 'Desktops can',
  只看: 'View Only',
  查看和操作: 'View and Control',
  '对方能看到所选应用的全部窗口，包括消息、文件和密码；选「查看和操作」时，对方能像坐在这台 Mac 前一样使用它们。':
    'Paired desktops see every window of the apps you choose, including messages, files and passwords. With View and Control, they can use those apps as if sitting at this Mac.',
  '缺少 macOS「屏幕录制」授权': 'macOS screen recording access is missing',
  '请在「系统设置 → 隐私与安全性 → 屏幕与系统音频录制」里允许 Mica。如果开关已经开着，那是旧版 Mica 的授权，已经无效：点下面的按钮，再打开一次。':
    'Allow Mica in System Settings → Privacy & Security → Screen & System Audio Recording. If it’s already on, that access belongs to an earlier version of Mica and no longer works. Use the button below, then turn it on again.',
  打开屏幕录制设置: 'Open Screen Recording Settings',
  '缺少 macOS「辅助功能」授权，不能操作鼠标和键盘':
    'macOS accessibility access is missing, so the mouse and keyboard can’t be controlled',
  '请在「系统设置 → 隐私与安全性 → 辅助功能」里允许 Mica，或改成「只看」。如果开关已经开着，那是旧版 Mica 的授权，已经无效：点下面的按钮，再打开一次。':
    'Allow Mica in System Settings → Privacy & Security → Accessibility, or choose View Only. If it’s already on, that access belongs to an earlier version of Mica and no longer works. Use the button below, then turn it on again.',
  打开辅助功能设置: 'Open Accessibility Settings',
  可以打开的应用: 'Apps desktops can open',
  '{0} 个': '{0}',
  '把应用从「访达」拖进这个窗口，也能添加。': 'You can also drag apps from Finder into this window.',
  '共享时要注意什么？': 'What should I know before sharing?',
  '应用名单用来减少误选，不是隔离：编辑器自带的终端也会被看到，可操作时对方能在里面执行命令。系统设置、Mica 和已知的终端、密码管理软件不能添加；名单不可能齐全，看到其他终端或密码管理软件也不要加。':
    'The app list helps you avoid mistakes. It isn’t a sandbox. A terminal inside an editor is visible too, and with View and Control desktops can run commands in it. System Settings, Mica, and known terminals and password managers can’t be added. That list can’t be complete, so don’t add other terminals or password managers either.',
  '有人查看期间，这台 Mac 的屏幕会保持点亮。远程窗口开启后没有时间限制，直到你停止共享、更换配对码、停止服务或退出 Mica；应用名单会记住，下次由你重新开启。':
    'While someone is viewing, this Mac’s screen stays on. Remote Window has no time limit. It stays on until you stop sharing, change the pairing code, stop the service or quit Mica. Mica remembers the app list, and you turn Remote Window on again yourself.',
  '移除 {0}': 'Remove {0}',
  '已移除 {0}。': 'Removed {0}.',
  添加应用: 'Add App',
  搜索应用: 'Search apps',
  '从访达选择…': 'Choose in Finder…',
  '已添加 {0}。': 'Added {0}.',
  '{0} 项不能添加：只支持应用，终端、密码管理软件和系统设置除外。':
    'Items not added: {0}. Only apps can be added, except terminals, password managers and System Settings.',
  '已经在名单里了。': 'Already in the list.',
  已添加: 'Added',
  添加: 'Add',
  正在运行: 'Running now',
  其他应用: 'Other apps',
  '没有找到。可以点「从访达选择」。': 'Nothing found. Try Choose in Finder.',
  '正在读取这台 Mac 上的应用…': 'Reading the apps on this Mac…',
  选择要共享的应用: 'Choose apps to share',
  选择要共享的文件夹: 'Choose folders to share',
  松开即可添加应用: 'Drop to add apps',
  松开即可添加: 'Drop to add',
  松开即可共享文件夹: 'Drop to share folders',
  '请先启动服务，再开启远程窗口。': 'Start the service before turning on Remote Window.',
  '名单里的应用都找不到了，请重新添加应用。': 'None of the listed apps can be found. Add the apps again.',
  'Mica 还没有「屏幕录制」授权，远程窗口没有开启。请在系统设置里允许 Mica，再试一次。':
    'Mica doesn’t have screen recording access, so Remote Window is still off. Allow Mica in System Settings and try again.',
  'Mica 还没有「辅助功能」授权，不能操作鼠标和键盘，远程窗口没有开启。请在系统设置里允许 Mica，或改成「只看」。':
    'Mica doesn’t have accessibility access and can’t control the mouse and keyboard, so Remote Window is still off. Allow Mica in System Settings, or choose View Only.',
  '开启途中被停止，远程窗口没有开启。需要时请再开启一次。':
    'Remote Window was stopped while turning on, so it’s still off. Turn it on again when you need it.',
  '无法读取窗口，远程窗口没有开启。请稍后重试。':
    'Couldn’t read the windows, so Remote Window is still off. Try again later.',
  '最多添加 64 个应用。': 'You can add up to 64 apps.',
  '无法打开系统设置，请手动前往「隐私与安全性 → 辅助功能」。':
    'Couldn’t open System Settings. Go to Privacy & Security → Accessibility yourself.',
  '无法打开系统设置，请手动前往「隐私与安全性 → 屏幕与系统音频录制」。':
    'Couldn’t open System Settings. Go to Privacy & Security → Screen & System Audio Recording yourself.',
  '无法读取这台 Mac 上的应用，请稍后重试。': 'Couldn’t read the apps on this Mac. Try again later.',

  /* 配对 */
  '每台桌面只需输入一次配对码，以后自动连接。':
    'Enter the pairing code once on each desktop. After that it connects on its own.',
  配对码: 'Pairing code',
  复制配对码: 'Copy Pairing Code',
  '更换…': 'Change…',
  '它一直有效，直到你更换。知道配对码的人可以从这台 Mac 的浏览器连接 Mica，请不要发给别人。':
    'It stays valid until you change it. Anyone who knows it can connect to Mica from a browser on this Mac, so don’t share it.',
  '它一直有效，直到你更换。同一网络里知道配对码的人都可以连接 Mica，请不要发给别人。':
    'It stays valid until you change it. Anyone on the same network who knows it can connect to Mica, so don’t share it.',
  已连接的桌面: 'Connected desktop',
  连接地址: 'Connection address',
  允许配对的桌面: 'Desktop allowed to pair',
  更改: 'Edit',
  更改允许配对的桌面: 'Edit the desktop allowed to pair',
  怎样连接: 'How to connect',
  '在这台 Mac 的浏览器里打开网页桌面。第一次用时，先到「设置 → 远程目标」添加目标：填上面的连接地址，勾选「文件管理」「远程窗口」和「终端」。':
    'Open the web desktop in a browser on this Mac. The first time, go to Settings → Remote targets and add a target: enter the connection address above and select Files, Remote windows and Terminal.',
  '在另一台电脑上信任你选的证书，再用浏览器打开网页桌面。':
    'On the other computer, trust the certificate you chose. Then open the web desktop in a browser.',
  '第一次用时，先到桌面的「设置 → 远程目标」添加目标：填上面的连接地址，勾选「文件管理」「远程窗口」和「终端」。':
    'The first time, go to the desktop’s Settings → Remote targets and add a target: enter the connection address above and select Files, Remote windows and Terminal.',
  '选刚添加的目标，填入配对码，点「连接」。': 'Choose the target you added, enter the pairing code and click Connect.',
  '从顶栏的「网关」进入配对。在「访达」的「网络」或「远程窗口」里也可以。':
    'Start pairing from Gateway in the menu bar. You can also do it from Network in Finder or from Remote Window.',
  '选刚添加的目标，填入配对码，点「连接」。以后打开桌面就会自动连上。':
    'Choose the target you added, enter the pairing code and click Connect. From then on, the desktop connects when you open it.',
  '现在没有桌面连接。配对过的桌面打开后会自动连接。':
    'No desktop is connected now. A paired desktop connects when you open it.',
  '现在没有桌面连接。': 'No desktop is connected now.',
  '服务没有启动，桌面连接不上。': 'The service isn’t running, so desktops can’t connect.',
  '不限，只凭配对码': 'Any, with the pairing code',
  '已复制配对码。': 'Pairing code copied.',
  '已选中配对码，请按 ⌘C 复制。': 'Pairing code selected. Press ⌘C to copy it.',
  更换配对码: 'Change Pairing Code',
  '旧码立即失效，现在连接的桌面会断开，要用新码重新配对一次。正在开启的远程窗口和正在用的终端也会关闭。':
    'The old code stops working right away. Connected desktops disconnect and need to pair again with the new code. Remote Window turns off and any open terminal ends.',
  新的配对码: 'New pairing code',
  留空则随机生成: 'Leave blank for a random code',
  '自己填写时要有 16 到 64 位，只用字母、数字、下划线和连字符，并且至少有 8 个不同的字符。':
    'To choose your own, use 16 to 64 letters, digits, underscores and hyphens, with at least 8 different characters.',
  '配对码要有 16 到 64 位，只用字母、数字、下划线和连字符，并且至少有 8 个不同的字符。':
    'The code needs 16 to 64 letters, digits, underscores and hyphens, with at least 8 different characters.',
  更换: 'Change',
  '已更换配对码。请在桌面用新码重新配对一次。': 'Pairing code changed. Pair again on the desktop with the new code.',

  /* 设置 */
  运行环境: 'Runtime',
  后台服务: 'Background service',
  '关闭窗口后 Mica 继续运行；按 ⌘Q 退出时停止服务。':
    'Mica keeps running after you close this window. Press ⌘Q to quit and stop the service.',
  语言: 'Language',
  跟随系统: 'Same as System',
  版本: 'Version',
  设置没有保存: 'Settings weren’t saved',
  '现在的设置这次有效，但重新启动服务或重新打开 Mica 后会回到原来的，配对码也可能变。请检查主目录下 .aiao-gateway 文件夹的权限和磁盘空间。':
    'These settings work for now, but Mica goes back to the earlier ones when you restart the service or reopen Mica, and the pairing code may change. Check disk space and the permissions of the .aiao-gateway folder in your home folder.',
  '填浏览器地址栏里的协议、域名和端口，例如 https://desktop.aiao.io 或 http://localhost:4410。留空时不限来源，只凭配对码连接。Mac 上的 Aiao Desktop 安装版不用填，凭配对码就能连接。':
    'Enter the scheme, domain and port from the browser’s address bar, such as https://desktop.aiao.io or http://localhost:4410. Leave it blank to accept any desktop that has the pairing code. The Aiao Desktop app for Mac does not need to be listed; the pairing code is enough.',
  本机端口: 'Port on this Mac',
  '换了端口，桌面「设置 → 远程目标」里的目标也要改成同一个。':
    'If you change the port, change it for the target in the desktop’s Settings → Remote targets too.',
  '开启局域网服务期间不用这个端口。': 'This port isn’t used while LAN access is on.',
  保存并重启服务: 'Save and Restart Service',
  '已经生效，但没能保存：重新启动服务或重新打开 Mica，会回到原来的设置。请检查主目录下 .aiao-gateway 文件夹的权限和磁盘空间。':
    'This is in effect but wasn’t saved, so Mica goes back to the earlier setting when you restart the service or reopen Mica. Check disk space and the permissions of the .aiao-gateway folder in your home folder.',
  '无法保存设置，请检查主目录下 .aiao-gateway 文件夹的权限和磁盘空间。':
    'Couldn’t save the settings. Check disk space and the permissions of the .aiao-gateway folder in your home folder.',
  '请检查桌面来源。': 'Check the desktop address.',
  '端口无效。': 'That port isn’t valid.',
  '请检查桌面来源、项目目录和模型地址。仅本机允许 HTTP。':
    'Check the desktop address. HTTP is allowed only for this Mac.',
  '端口被占用，请更换端口或停止其他网关。': 'The port is in use. Choose another one or stop the other gateway.',
  '启动失败，请检查项目目录权限，或关闭使用同一会话目录的其他网关。':
    'The service couldn’t start. Close any other gateway running on this Mac and try again.',
  '当前状态不支持此操作。': 'That can’t be done right now.',

  /* 从另一台电脑连接 */
  '让同一网络里的另一台电脑也能连接这台 Mac。': 'Let another computer on the same network connect to this Mac.',
  '外网访问开着，两种只能开一个。要用局域网服务，先关闭外网访问。':
    'Outside access is on, and only one of the two can be on. To use LAN access, turn off outside access first.',
  '打开「外网访问」': 'Open Outside Access',
  '开启后，同一网络里知道配对码的人都能连接。Mica 改用加密的局域网地址，这台 Mac 上的浏览器也要用新地址。':
    'When this is on, anyone on the same network who knows the pairing code can connect. Mica switches to an encrypted LAN address, and browsers on this Mac need the new address too.',
  '这台 Mac 的地址': 'This Mac’s address',
  '这台 Mac 现在没有局域网地址。请先连上 Wi-Fi 或网线。':
    'This Mac has no LAN address now. Connect to Wi-Fi or a wired network first.',
  局域网端口: 'LAN port',
  证书: 'Certificate',
  私钥: 'Private key',
  '选择…': 'Choose…',
  '选择证书…': 'Choose certificate…',
  '选择私钥…': 'Choose private key…',
  选择证书: 'Choose a certificate',
  选择私钥: 'Choose a private key',
  '都是 PEM 文件。证书里要写着上面选的地址，另一台电脑也要信任它。':
    'Both are PEM files. The certificate must include the address chosen above, and the other computer must trust it.',
  怎样准备证书: 'How to get a certificate',
  复制连接地址: 'Copy connection address',
  '换了网络、地址或证书时，先关闭，改好再开启。':
    'If the network, address or certificate changes, turn this off, update it and turn it on again.',
  '开启和关闭都会重启服务，正在开启的远程窗口和正在用的终端会关闭。':
    'Turning this on or off restarts the service, turns off Remote Window and ends any open terminal.',
  开启局域网服务: 'Turn On LAN Access',
  关闭局域网服务: 'Turn Off LAN Access',
  '已开启局域网服务。桌面要用新的连接地址添加目标。':
    'LAN access is on. On the desktop, add a target with the new connection address.',
  '已关闭局域网服务，现在只有这台 Mac 能连接。': 'LAN access is off. Now only this Mac can connect.',
  '已复制连接地址。': 'Connection address copied.',
  '已选中连接地址，请按 ⌘C 复制。': 'Connection address selected. Press ⌘C to copy it.',
  '从另一台电脑连接时，不能不限来源。请先填写允许配对的桌面。':
    'Desktops on other computers can’t be left unrestricted. Fill in Desktop allowed to pair first.',
  '从另一台电脑连接时，允许配对的桌面要用 https:// 开头的地址。':
    'To connect from another computer, the desktop allowed to pair must use an https:// address.',
  '请选择这台 Mac 的地址。': 'Choose this Mac’s address.',
  '这台 Mac 现在没有所选的地址。请连上对应的网络，或重新选择。':
    'This Mac doesn’t have the chosen address now. Connect to that network or choose another address.',
  '局域网端口要在 1024 到 65535 之间。': 'The LAN port must be between 1024 and 65535.',
  '请选择证书和私钥。': 'Choose a certificate and a private key.',
  '还没读到证书和私钥。如果 macOS 弹出询问，请允许后再试一次。':
    'The certificate and private key haven’t been read yet. If macOS asks for permission, allow it and try again.',
  '读不到证书，请检查文件的位置和权限。': 'Couldn’t read the certificate. Check where the file is and its permissions.',
  '读不到私钥，请检查文件的位置和权限。': 'Couldn’t read the private key. Check where the file is and its permissions.',
  '证书不是 PEM 格式。': 'The certificate isn’t a PEM file.',
  '证书已损坏，请重新选择。': 'The certificate is damaged. Choose another one.',
  '证书已经过期，请换一份新的。': 'The certificate has expired. Choose a new one.',
  '证书还没到生效时间，请检查这台 Mac 的时间。': 'The certificate isn’t valid yet. Check the clock on this Mac.',
  '证书里没有所选的地址，请用这个地址重新签发。':
    'The certificate doesn’t include the chosen address. Issue a new one for that address.',
  '证书和私钥不是一对，请重新选择。': 'The certificate and private key don’t match. Choose them again.',
  '私钥带着密码，Mica 打不开。请换成不带密码的私钥。':
    'The private key has a password, so Mica can’t open it. Use a private key without one.',
  '私钥不是 PEM 格式，或已损坏。': 'The private key isn’t a PEM file or is damaged.',

  /* 从外网连接 */
  '局域网服务开着，两种只能开一个。要从外网连接，先关闭局域网服务。':
    'LAN access is on, and only one of the two can be on. To connect from outside, turn off LAN access first.',
  设置步骤: 'Set it up',
  转发的命令: 'Forwarding commands',
  '两台电脑不在同一个网络时，经你自己的 Tailscale 或 Cloudflare 账号连接，仍要输入配对码。':
    'When the two computers aren’t on the same network, connect through your own Tailscale or Cloudflare account. You still need the pairing code.',
  用哪一种: 'Connect through',
  '推荐。只有你 Tailscale 网络里的设备能打开，中间的服务器看不到内容。两台电脑都要装 Tailscale。':
    'Recommended. Only devices in your Tailscale network can open the address, and no server in between can read the content. Both computers need Tailscale.',
  '另一台电脑不用装软件，但要有自己的域名。互联网上任何人都能打开这个地址，Cloudflare 能看到传输的全部内容。':
    'The other computer needs no software, but you need your own domain. Anyone on the internet can open the address, and Cloudflare can see everything that’s sent.',
  '准备一个 Cloudflare 账号，和一个已经托管在 Cloudflare 的域名。':
    'Have a Cloudflare account and a domain that Cloudflare already manages.',
  '在这台 Mac 的「终端」运行下面「安装」的命令。没有 Homebrew 时，从 Cloudflare 的网站下载 cloudflared。':
    'In Terminal on this Mac, run the “Install” command below. If you don’t have Homebrew, download cloudflared from Cloudflare’s website.',
  '在 Cloudflare 后台打开 Networking → Tunnels，新建隧道，选 macOS，再到这台 Mac 的「终端」运行它给出的命令。后台显示已连接，就做好了。命令里的令牌等同密码，不要发给别人。':
    'In the Cloudflare dashboard, open Networking → Tunnels, create a tunnel and choose macOS. Then run the command it gives you in Terminal on this Mac. You’re done when the dashboard shows the tunnel as connected. The token in the command works like a password, so don’t share it.',
  '在隧道的 Routes 里添加 Published application：选你的域名，只填一级子域名，Service URL 填下面「转发到」的地址。HTTP Host Header 留空，也不要给它加 Access 登录。':
    'Under the tunnel’s Routes, add a published application: choose your domain, enter a single-level subdomain, and set Service URL to the “Forward to” address below. Leave HTTP Host Header empty, and don’t put an Access login in front of it.',
  '在下面填写这个地址，例如 https://mica.example.com，再开启外网访问。':
    'Enter the address below, for example https://mica.example.com, then turn on outside access.',
  '在另一台电脑上打开网页桌面，用这个地址添加目标，不用装别的软件。免费和 Pro 套餐一次最多上传 100 MB，更大的文件传不上去。':
    'On the other computer, open the web desktop and add a target with this address. It needs no other software. The Free and Pro plans allow uploads of up to 100 MB each, so larger files won’t go through.',
  安装: 'Install',
  转发到: 'Forward to',
  停止隧道: 'Stop the tunnel',
  复制安装的命令: 'Copy the install command',
  复制转发到的地址: 'Copy the address to forward to',
  复制停止隧道的命令: 'Copy the command that stops the tunnel',
  'Mica 不会替你运行这些命令。关闭外网访问后，隧道还在转发，只是 Mica 不再接受。「停止隧道」会停掉这台 Mac 上的全部隧道；只想停这一个，就在 Routes 里删掉它。':
    'Mica doesn’t run these commands for you. After you turn off outside access, the tunnel keeps forwarding, but Mica no longer accepts it. “Stop the tunnel” stops every tunnel on this Mac. To stop just this one, delete it under Routes.',
  '互联网上任何人都能打开这个地址，只靠「允许配对的桌面」和配对码挡住。知道配对码就能使用你开放的文件夹、窗口和终端。Cloudflare 能看到传输的全部内容，包括文件、窗口画面、键盘输入、终端输出和配对码。':
    'Anyone on the internet can open this address. Only the desktop allowed to pair and the pairing code keep them out. Anyone with the pairing code can use the folders, windows and terminal you’ve opened up. Cloudflare can see everything that’s sent, including files, window images, what you type, terminal output and the pairing code.',
  '外网访问开着：互联网上知道配对码的人都能连接。连接过的浏览器会一直记住它。':
    'Outside access is on: anyone on the internet who knows the pairing code can connect. Browsers that have connected keep the code.',
  '已复制地址。': 'Address copied.',
  '已选中地址，请按 ⌘C 复制。': 'Address selected. Press ⌘C to copy it.',
  'Tailscale 的地址以 .ts.net 结尾，请核对。': 'Tailscale addresses end in .ts.net. Check the address.',
  '这是 Tailscale 的地址，请在上面改选 Tailscale。': 'This is a Tailscale address. Choose Tailscale above.',
  '临时隧道的地址每次都会变，请用你自己的域名。': 'Quick tunnel addresses change every time. Use your own domain.',
  '请填写你自己的域名，例如 https://mica.example.com。': 'Enter your own domain, for example https://mica.example.com.',
  '连不上这个地址。请确认 Tailscale 已连接、后台启用了 HTTPS Certificates，再重新运行「开始转发」的命令。':
    'Couldn’t connect to this address. Make sure Tailscale is connected and HTTPS Certificates is enabled in the admin console, then run the “Start forwarding” command again.',
  '找不到这个地址。请核对有没有写错，以及隧道的 Routes 里有没有它。':
    'This address can’t be found. Check it for typos, and make sure it’s listed under the tunnel’s Routes.',
  '这个地址没有有效的证书。请用一级子域名，例如 mica.example.com；再多一级就没有证书。':
    'This address has no valid certificate. Use a single-level subdomain such as mica.example.com. Deeper subdomains don’t get a certificate.',
  '连不上这个地址。请核对有没有写错，并检查这台 Mac 的网络。':
    'Couldn’t connect to this address. Check it for typos, and check this Mac’s network.',
  '隧道开着，但没有连到 Mica。请把 Routes 里的 Service URL 改成下面「转发到」的地址。':
    'The tunnel is running but doesn’t reach Mica. Under Routes, set Service URL to the “Forward to” address below.',
  '这个地址前面有登录页，桌面过不去。请在 Cloudflare 后台去掉给它加的 Access 应用。':
    'There’s a sign-in page in front of this address, and the desktop can’t get past it. Remove its Access application in the Cloudflare dashboard.',
  '这个地址没有转到这个 Mica。请核对 Routes 里的域名和 Service URL。':
    'This address doesn’t reach this Mica. Check the domain and Service URL under Routes.',
  '到了这台 Mac，但主机名被改掉了。请在 Routes 里把 HTTP Host Header 留空。':
    'It reached this Mac, but the host name was changed. Under Routes, leave HTTP Host Header empty.',
  '隧道没有运行。请到 Cloudflare 后台查看，没有连接就重新运行后台给出的安装命令。':
    'The tunnel isn’t running. Check it in the Cloudflare dashboard. If it isn’t connected, run the install command from the dashboard again.',
  'Cloudflare 把请求拦下了。请在它的安全设置里，不要对这个地址做人机验证。':
    'Cloudflare blocked the request. In its security settings, turn off bot challenges for this address.',
  '在这台 Mac 上从 tailscale.com/download 下载并安装 Tailscale，打开它并登录。菜单栏里的 Tailscale 显示已连接，就做好了。':
    'On this Mac, download Tailscale from tailscale.com/download, install it, open it and sign in. You’re done when Tailscale in the menu bar shows Connected.',
  '在 Tailscale 后台的 Machines 页，把这台 Mac 改成不含个人信息的名字。下一步启用证书后，这个名字会永久公开。':
    'On the Machines page of the Tailscale admin console, give this Mac a name with no personal information. Once you enable certificates in the next step, the name becomes public for good.',
  '在后台的 DNS 页打开 MagicDNS，再启用 HTTPS Certificates。':
    'On the console’s DNS page, turn on MagicDNS, then enable HTTPS Certificates.',
  '在 Tailscale 的设置里安装命令行工具（CLI integration），再到「终端」运行下面「开始转发」的命令。显示 https:// 开头的地址，就做好了。':
    'In Tailscale’s settings, install the command line tool (CLI integration). Then run the “Start forwarding” command below in Terminal. You’re done when it shows an address starting with https://.',
  '点「读取地址」，或自己填写刚才显示的地址，再开启外网访问。':
    'Click Get Address, or enter the address you just saw, then turn on outside access.',
  外网地址: 'Outside address',
  读取地址: 'Get Address',
  复制外网地址: 'Copy outside address',
  '在另一台电脑上也安装 Tailscale，登录同一个账号，再打开网页桌面，用这个地址添加目标。浏览器询问时，允许访问本地网络。开着代理软件时，让 *.ts.net 不走代理。':
    'On the other computer, install Tailscale too and sign in to the same account. Then open the web desktop and add a target with this address. If the browser asks, allow access to the local network. If you use a proxy app, let *.ts.net bypass it.',
  检查连接: 'Check the connection',
  重新检查: 'Check Again',
  检查结果: 'Check results',
  '从这台 Mac 检查通过，不代表另一台电脑的网络也通。':
    'Passing the check from this Mac doesn’t prove that the other computer’s network works too.',
  开始转发: 'Start forwarding',
  停止转发: 'Stop forwarding',
  复制开始转发的命令: 'Copy the command that starts forwarding',
  复制停止转发的命令: 'Copy the command that stops forwarding',
  'Mica 不会替你运行这些命令。关闭外网访问后，Tailscale 还在转发，只是 Mica 不再接受。':
    'Mica doesn’t run these commands for you. After you turn off outside access, Tailscale keeps forwarding, but Mica no longer accepts it.',
  '开启外网访问…': 'Turn On Outside Access…',
  关闭外网访问: 'Turn Off Outside Access',
  '开启外网访问？': 'Turn on outside access?',
  '你 Tailscale 网络里的设备都能打开这个地址，知道配对码就能使用你开放的文件夹、窗口和终端。两台电脑无法直连时，加密的数据会经过 Tailscale 的中继，中继看不到内容。这台 Mac 在 Tailscale 里的名字和网络名会写进公开的证书日志，删不掉。':
    'Every device in your Tailscale network can open this address, and anyone with the pairing code can use the folders, windows and terminal you’ve opened up. When the two computers can’t connect directly, the encrypted data goes through Tailscale’s relays, which can’t read it. This Mac’s name in Tailscale and your network’s name go into the public certificate log and can’t be removed.',
  开启: 'Turn On',
  '外网访问开着：你 Tailscale 网络里知道配对码的人也能连接。连接过的浏览器会一直记住它。':
    'Outside access is on: anyone in your Tailscale network who knows the pairing code can connect too. Browsers that have connected keep the code.',
  '从另一台电脑连接时，在那台电脑的桌面用外网地址添加目标，其余步骤相同。':
    'To connect from another computer, add a target with the outside address on that computer’s desktop. The other steps are the same.',
  '从外网连接时，先到「外网访问」点「重新检查」，它会说明是哪一步不通。':
    'If you connect from outside, click Check Again under Outside Access. It tells you which step isn’t working.',
  '{0} 已从外网连接': '{0} connected from outside',
  '{0}（从外网连接）': '{0} (from outside)',
  找得到地址: 'The address can be found',
  能建立加密连接: 'The encrypted connection works',
  '到达的是这台 Mac': 'It reaches this Mac',
  允许配对的桌面能连接: 'The allowed desktop can connect',
  实时连接可用: 'Live connections work',
  通过: 'Passed',
  没有通过: 'Failed',
  没有检查: 'Not checked',
  '正在检查…': 'Checking…',
  '{0} 检查没有通过。{1}': 'Check failed at {0}. {1}',
  '{0} 检查全部通过。': 'All checks passed at {0}.',
  '已关闭外网访问，从外网连着的桌面已经断开。':
    'Outside access is off. Any desktop connected from outside has been disconnected.',
  '已填入这台 Mac 在 Tailscale 里的地址。': 'Filled in this Mac’s Tailscale address.',
  '已复制外网地址。': 'Outside address copied.',
  '已选中外网地址，请按 ⌘C 复制。': 'Outside address selected. Press ⌘C to copy it.',
  '已复制命令。': 'Command copied.',
  '已选中命令，请按 ⌘C 复制。': 'Command selected. Press ⌘C to copy it.',
  '外网访问和局域网服务只能开一个。请先关闭另一个。':
    'Outside access and LAN access can’t both be on. Turn the other one off first.',
  '从外网连接时，不能不限来源。请先填写允许配对的桌面。':
    'Outside access doesn’t work with any desktop allowed. Enter the desktop allowed to pair first.',
  '从外网连接时，允许配对的桌面要用 https:// 开头的地址。':
    'For outside access, the desktop allowed to pair must have an address starting with https://.',
  '请填写外网地址。': 'Enter the outside address.',
  '外网地址要用 https:// 开头，只填到域名，后面不要有别的内容。':
    'The outside address must start with https:// and end at the domain, with nothing after it.',
  '找不到这个地址。请核对有没有写错，以及 Tailscale 是不是已经登录并连接。':
    'This address can’t be found. Check it for typos, and make sure Tailscale is signed in and connected.',
  '这个地址的证书无效。请核对地址，并在 Tailscale 后台启用 HTTPS Certificates。':
    'This address doesn’t have a valid certificate. Check the address, and enable HTTPS Certificates in the Tailscale admin console.',
  '这个地址开着 Funnel，整个互联网都能打开。请重新运行「开始转发」的命令，它会关掉 Funnel。':
    'Funnel is on for this address, so the whole internet can open it. Run the “Start forwarding” command again to turn Funnel off.',
  '到了这台 Mac，但主机名被转发程序改掉了。请去掉改写主机名的设置。':
    'It reached this Mac, but the forwarding app changed the host name. Remove the setting that rewrites it.',
  '转发开着，但没有连到 Mica，可能是端口不对。请重新运行「开始转发」的命令。':
    'Forwarding is on but doesn’t reach Mica, possibly because of the wrong port. Run the “Start forwarding” command again.',
  '这个地址先跳到了别的页面，例如登录页。请去掉它，只转发到 Mica。':
    'This address redirects to another page first, such as a sign-in page. Remove it so the address goes straight to Mica.',
  '这个地址到了别的程序或另一台电脑，不是这个 Mica。请重新运行「开始转发」的命令。':
    'This address reaches another app or computer, not this Mica. Run the “Start forwarding” command again.',
  '允许配对的桌面从这个地址连不上。请关闭外网访问，再重新开启。':
    'The allowed desktop can’t connect at this address. Turn outside access off, then on again.',
  '实时连接没有建立，文件夹、窗口和终端都用不了。请确认转发程序支持 WebSocket。':
    'The live connection didn’t open, so folders, windows and the terminal won’t work. Make sure the forwarding app supports WebSocket.',
  '没有读到 Tailscale 的地址。请确认已经安装并打开，或者自己填写。':
    'Couldn’t get the address from Tailscale. Make sure it’s installed and open, or enter the address yourself.',
  'Tailscale 还没有连接。请打开它并登录，再试一次。': 'Tailscale isn’t connected. Open it, sign in and try again.',

  /* 帮助 */
  '连接不上怎么办？': 'What if the desktop can’t connect?',
  '先看左侧是不是「服务运行中」。「配对」页里允许配对的桌面，要与浏览器地址栏的协议、域名和端口完全一致。浏览器询问时，允许桌面访问本地网络。':
    'Check that the sidebar says Service running. The desktop allowed to pair, shown under Pairing, must match the scheme, domain and port in the browser’s address bar exactly. If the browser asks, let the desktop access your local network.',
  '端口被占用时，在「设置」里换一个，桌面也要填同一个。':
    'If the port is in use, choose another one in Settings and enter the same port on the desktop.',
  '从另一台电脑连接时，两台电脑要在同一网络，那台电脑要信任你选的证书。这台 Mac 开着防火墙时，要允许传入连接。':
    'To connect from another computer, both must be on the same network, and the other computer must trust the certificate you chose. If the firewall on this Mac is on, allow incoming connections.',
  '开着 Clash Verge 时连不上怎么办？': 'What if I can’t connect while Clash Verge is on?',
  '用 Tailscale 的地址连接时，浏览器会把请求交给代理，所以打不开。两台电脑只要开着代理软件，都要让这个地址不走代理。局域网和 Cloudflare 的地址一般不用改。':
    'With a Tailscale address, the browser hands the request to the proxy, so it doesn’t open. On each computer that runs a proxy app, let this address bypass the proxy. LAN and Cloudflare addresses usually need no change.',
  '在 Clash Verge 的「设置」里，点「系统代理」旁边的齿轮。':
    'In Clash Verge’s Settings, click the gear next to System Proxy.',
  '关掉「始终使用默认绕过」。下面会出现「代理绕过设置」，原来的内容已经填好。':
    'Turn off Always use Default Bypass. Proxy Bypass Settings appears below, already filled in with the defaults.',
  加上: 'Add',
  复制要绕过的地址: 'Copy the address to bypass',
  '保存，再刷新桌面的网页。': 'Save, then reload the desktop’s web page.',
  '用浏览器直接打开外网地址，显示 403 就说明通了。这里的名称以 Clash Verge 2.6.0 为准，其他代理软件也要加上同一项。':
    'Open the outside address directly in the browser. If it shows 403, it’s working. The names here are from Clash Verge 2.6.0. In other proxy apps, add the same entry.',
  '怎样准备局域网的证书？': 'How do I get a certificate for LAN access?',
  '可以用 mkcert 这个工具。在这台 Mac 的终端里运行 mkcert 加这台 Mac 的地址，例如 mkcert 192.168.1.20，会得到证书和私钥两个文件。':
    'You can use a tool called mkcert. In Terminal on this Mac, run mkcert followed by this Mac’s address, for example mkcert 192.168.1.20. You get two files: the certificate and the private key.',
  '再运行 mkcert -CAROOT，把显示的文件夹里的 rootCA.pem 复制到另一台 Mac，用「钥匙串访问」打开并设为始终信任。同一个文件夹里的 rootCA-key.pem 不要给任何人。':
    'Then run mkcert -CAROOT and copy rootCA.pem from the folder it shows to the other Mac. Open it in Keychain Access there and set it to Always Trust. Never give anyone rootCA-key.pem from the same folder.',
  '路由器可能会换掉这台 Mac 的地址，换了就要重新签发。最好在路由器里把地址固定下来。':
    'Your router may give this Mac a different address, and then you need a new certificate. It’s best to reserve the address in the router.',
  '首次启动需要下载什么？': 'What does the first start download?',
  '只需要 Node.js。优先使用签名、版本和架构匹配的本机 Node.js，没有兼容版本时才下载。':
    'Only Node.js. Mica uses the one on this Mac if its signature, version and architecture match, and downloads it only if there’s no compatible version.',
  '系统时区在中国大陆时先用国内镜像（npmmirror、华为云），其他地区先用 nodejs.org 和 npm 官方仓库。太慢或中断会自动换源，接着已下载的部分继续。无论从哪里下载，内容都要与安装包内的校验值一致。':
    'With a time zone in mainland China, Mica tries mirrors there first (npmmirror, Huawei Cloud). Elsewhere it starts with nodejs.org and the npm registry. If a download is slow or interrupted, Mica switches source and continues from where it stopped. Every download must match the checksums inside the app.',
  '不会覆盖已有安装。下载失败时，请检查网络和可用磁盘空间，再点「重试」。':
    'Existing installations aren’t changed. If a download fails, check your network and free disk space, then click Try Again.',
  '设置保存在哪里？': 'Where are settings stored?',
  '配对码、共享的文件夹、应用名单和其他设置在 ~/.aiao-gateway/mica.json，只有你能读。':
    'The pairing code, shared folders, app list and other settings are in ~/.aiao-gateway/mica.json. Only you can read it.',

  /* 宿主（main.rs、runtime.rs） */
  '本机服务没有响应，请重新启动。': 'The service isn’t responding. Start it again.',
  '无法定位用户主目录。': 'Couldn’t find your home folder.',
  '无法启动运行环境，请重新打开 Mica。': 'Couldn’t start Node.js. Reopen Mica.',
  '无效操作。': 'That isn’t a valid action.',
  '服务已经启动。': 'The service is already running.',
  '请先启动服务。': 'Start the service first.',
  '找不到内置服务。': 'Part of Mica is missing. Install it again.',
  '找不到用户目录。': 'Couldn’t find your home folder.',
  '找不到数据目录。': 'Couldn’t find the app data folder.',
  '运行环境尚未就绪。': 'Mica isn’t ready yet.',
  '无法写入运行环境，请检查磁盘空间和目录权限。':
    'Couldn’t save the download. Check disk space and folder permissions.',
  '下载未完成，官方源和镜像都没有下完。请检查网络后重试。':
    'The download didn’t finish from the official source or the mirrors. Check your network and try again.',
  '运行环境校验失败，未使用下载的文件。请重试。': 'The download didn’t pass verification and wasn’t used. Try again.',
  '安装清单无效，请重新安装 Mica。': 'The app’s file list isn’t valid. Install Mica again.',
  '另一个 Mica 窗口正在准备运行环境，请稍后重试。': 'Another copy of Mica is preparing now. Try again in a moment.'
};
