const { app } = require('electron');
const path = require('path');
const fs = require('fs');

app.whenReady().then(async () => {
  console.log('Test Helper Started');
  
  const { RcloneHelper, PrefsFields, ProfileStatus } = require('./rcloneHelper');
  const helper = new RcloneHelper();
  
  // 1. Test version and WinFsp status
  console.log('Rclone Version:', await helper.getRcVersion());
  console.log('WinFsp Installed:', helper.isWinFspInstalled());
  
  // 2. Test listRemotes
  const remotes = await helper.listRemotes();
  console.log('Configured Remotes:', remotes);
  if (!remotes.includes('mock-remote')) {
    console.error('FAIL: mock-remote not found in remotes list');
    app.exit(1);
    return;
  }
  
  // 3. Test initial status
  console.log('Initial Status:', helper.getStatus('mock-remote'));
  
  // 4. Test watchProfile
  console.log('Starting watchProfile...');
  
  // Ensure watch folder exists
  const watchPath = path.join(helper.getSetting(PrefsFields.PREFKEY_BASE_MOUNT_PATH), 'mock-remote');
  console.log('Watch Path:', watchPath);
  
  helper.watchProfile('mock-remote', (profile, status, message) => {
    console.log(`STATUS CHANGE [${profile}]:`, status, message || '');
  });
  
  // Wait for watch to initialize
  await new Promise(resolve => setTimeout(resolve, 2000));
  console.log('Current Status:', helper.getStatus('mock-remote'));
  
  // 5. Test file creation detection
  console.log('Creating test file locally...');
  const testFile = path.join(watchPath, 'test-file.txt');
  fs.writeFileSync(testFile, 'Hello Rclone Watcher!');
  
  // Wait for watcher to detect and trigger sync
  console.log('Waiting for watcher to sync file creation...');
  await new Promise(resolve => setTimeout(resolve, 5000));
  
  // Check if synced to mock remote destination
  const destFile = path.join('C:\\Users\\mr341\\rclone_mock_source', 'test-file.txt');
  if (fs.existsSync(destFile)) {
    console.log('SUCCESS: test-file.txt synced successfully to mock-remote source!');
  } else {
    console.error('FAIL: test-file.txt not found in mock-remote destination');
  }
  
  // 6. Test file deletion detection
  console.log('Deleting test file locally...');
  fs.unlinkSync(testFile);
  
  // Wait for watcher to detect and trigger sync
  console.log('Waiting for watcher to sync file deletion...');
  await new Promise(resolve => setTimeout(resolve, 5000));
  
  if (!fs.existsSync(destFile)) {
    console.log('SUCCESS: test-file.txt deletion synced successfully!');
  } else {
    console.error('FAIL: test-file.txt still exists in mock-remote destination');
  }
  
  // 7. Cleanup and exit
  console.log('Stopping watcher...');
  helper.unwatchProfile('mock-remote');
  
  console.log('Test complete!');
  app.exit(0);
});
