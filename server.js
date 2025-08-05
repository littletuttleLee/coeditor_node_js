const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const mongoose = require('mongoose');
// const Code = require('./models/Code');
const axios = require('axios'); // 用來發送 HTTP 請求

const File = require('./models/File');
const Folder = require('./models/Folder');
const Note = require('./models/Note');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const cursorMap = {}; // userId -> { fileId, line, ch, color }

const MONGO_URI = 'mongodb+srv://hongred164:MNI7dovhpE64axJV@cococo.ved05gw.mongodb.net/?retryWrites=true&w=majority&appName=cococo';
//MNI7dovhpE64axJV


const pistonApiUrl = 'https://emkc.org/api/v2/piston/execute'; // Piston 執行 API

mongoose.connect(MONGO_URI)
  .then(() => console.log('MongoDB connected'))
  .catch((err) => console.error(err));

app.use(express.static('public'));

// Socket.IO 協作邏輯
io.on('connection', async (socket) => {
//   console.log('User connected');
  // ✅ 取得 IP
  const ip = socket.handshake.headers['x-forwarded-for'] || socket.handshake.address;

  // ✅ 取得時間
  const time = new Date().toLocaleString(); // or use `new Date().toISOString()`

  console.log(`✅ 使用者連線：IP=${ip}, 時間=${time}`);

  // 傳送所有檔案清單
  const allFiles = await File.find().sort({ createdAt: 1 });
  socket.emit('file-list', { folders: [], files: allFiles }); // ✅ 對應前端 renderFileList 結構

  // 使用者請求切換或讀取檔案內容
  socket.on('get-file', async (fileId) => {
    const file = await File.findById(fileId);
    if (file) socket.emit('load-file', file);

    // 獲取筆記內容
    const note = await Note.findOne({ fileId });
    if (note) {
      socket.emit('load-note', note.content);
    } else {
      socket.emit('load-note', '');
    }
  });

  socket.on('register-client-id', (cid) => {
    socket.clientId = cid;  // ← 儲存用戶的 clientId
    // console.log('Registered clientId:', cid);
  });

  // 回傳資料夾與檔案結構
  socket.on('get-file-list', async () => {
    
    await broadcastFileStructure();
  });

  // 檔案內容改變
  socket.on('update-file', async ({ fileId, content, clientId }) => {
    // console.log('📝 收到更新:', fileId, clientId, content.slice(0, 30));

    try {
        await File.findByIdAndUpdate(fileId, { content });
        io.emit('external-update', { fileId, content, clientId });
    } catch (err) {
        console.error('❌ Mongo 更新失敗:', err);
    }

    // await File.findByIdAndUpdate(fileId, { content });
    // socket.broadcast.emit('external-update', { fileId, content, clientId }); // ✅ 加上 clientId
  });


  // 新增檔案
  socket.on('create-file', async ({ name, folderId = null  }) => {
    if (!name.includes('.')) name += '.txt';
    const exists = await File.findOne({ name, folderId });
    if (exists) return;

    const newFile = await File.create({ name, content: '', folderId  });
    
    // 同時創建筆記
    await Note.create({ fileId: newFile._id, content: '' });

    
    await broadcastFileStructure();
  });

  // 新增資料夾
  socket.on('create-folder', async ({ name, parentId = null }) => {
    await Folder.create({ name, parentId });
    
    await broadcastFileStructure();
  });

  // 刪除
  socket.on('delete-file', async (fileId) => {
    await File.findByIdAndDelete(fileId);

    // 刪除該檔案對應的筆記
    await Note.findOneAndDelete({ fileId });

    
    await broadcastFileStructure();
  });

  
  // 刪除資料夾（也刪掉其子檔案）
  socket.on('delete-folder', async (folderId) => {
    await Folder.findByIdAndDelete(folderId);
    await File.deleteMany({ folderId }); // 假設 File 有 folderId 欄位
      
    // 刪除該檔案對應的筆記
    await Note.deleteMany({ fileId });
    
    await broadcastFileStructure();
  });

  // 移動檔案或資料夾
  socket.on('move-file', async ({ fileId, folderId }) => {
    await File.findByIdAndUpdate(fileId, { folderId });
    await broadcastFileStructure();
  });

  socket.on('move-folder', async ({ folderId, newParentId }) => {
    await Folder.findByIdAndUpdate(folderId, { parentId: newParentId });
    await broadcastFileStructure();
  });

  // 重新命名
  socket.on('rename-file', async ({ fileId, newName }) => {
    await File.findByIdAndUpdate(fileId, { name: newName });

    await broadcastFileStructure();
  });

  //建立副本
  socket.on('copy-file', async ({ fileId }) => {
    const file = await File.findById(fileId);
    if (!file) return;

    const newName = file.name.replace(/(\.[^\.]+)?$/, '_copy$1');
    const newFile = await File.create({
      name: newName,
      content: file.content,
      folderId: file.folderId || null
    });

    await broadcastFileStructure();
  });

  // 改名資料夾
  socket.on('rename-folder', async ({ folderId, newName }) => {
    await Folder.findByIdAndUpdate(folderId, { name: newName });
    await broadcastFileStructure();
  });

  async function broadcastFileStructure() {
    const folders = await Folder.find().sort({ createdAt: 1 });
    const files = await File.find().sort({ createdAt: 1 });
    io.emit('file-list', { folders, files });
  }


  socket.on('cursor-position', data => {
  // 當收到游標位置時，儲存游標資料並加上 socketId
  cursorMap[data.userId] = { ...data, socketId: socket.id };
  // 向其他用戶廣播更新游標
  socket.broadcast.emit('update-cursor', data);
});

socket.on('get-cursors-for-file', (fileId) => {
  // 遍歷所有用戶的游標資料，並傳送給當前用戶
  for (const userId in cursorMap) {
    const info = cursorMap[userId];
    // 只傳送同檔案但不是當前用戶的游標位置
    if (info.fileId === fileId && userId !== socket.clientId) {
      socket.emit('update-cursor', info);
    }
  }
});

socket.on('user-switched-file', ({ userId, fileId }) => {
  // 用戶切換檔案時更新游標資料
  if (cursorMap[userId]) {
    cursorMap[userId].fileId = fileId;
  }
  // 清除該用戶在舊檔案中的游標
  socket.broadcast.emit('clear-user-cursor', { userId });
});

  //程式執行區

  // 接收來自前端的程式碼執行請求
  socket.on('run-code', async (data) => {
      const { ext, content } = data;

      // 根據檔案副檔名選擇語言
      const languageMap = {
        js: { language: 'nodejs16', version: '16' },
        py: { language: 'python', version: '3' },
        cpp: { language: 'cpp', version: 'latest' },
        java: { language: 'java', version: '11' },
        ruby: { language: 'ruby', version: '3.0' },
        go: { language: 'go', version: '1.18' },
        ts: { language: 'typescript', version: '4.4' },
      };

      const language = languageMap[ext];
      if (!language) {
          socket.emit('execution-output', '不支援的語言！');
          return;
      }

      const { language: lang, version } = language;
      // console.log(content);

      try {
          // 發送請求給 Piston API 執行程式碼
          const response = await axios.post(pistonApiUrl, {
            language: lang,
            version: version,  // 添加版本號
            source: content,
            files: [
              {
                name: `temp_script.${ext}`, // 使用副檔名來命名檔案
                content: content, // 源碼內容作為 UTF-8 編碼的檔案內容
              },
            ],
          });
          

          // 確保 response 內有 output 或 stdout
          const output = response.data.run ? response.data.run.stdout : response.data.output;
          if (output) {
            socket.emit('execution-output', output);
          } else {
            socket.emit('execution-output', '程式執行沒有輸出');
          }
      } catch (error) {
          console.error('程式執行錯誤:', error);
          socket.emit('execution-output', '執行程式碼時發生錯誤！');
      }
  });

  // 當用戶斷開連線時，清除游標資料
  socket.on('disconnect', () => {
    // 清除該用戶的游標資料
    for (const userId in cursorMap) {
      if (cursorMap[userId].socketId === socket.id) {
        delete cursorMap[userId]; // 刪除對應用戶的游標
        break; // 只刪除與當前用戶對應的游標
      }
    }
    console.log(`🔌 用戶斷開連接: ${socket.id}`);
  });

  // 更新筆記
  socket.on('update-note', async ({ fileId, content, clientId }) => {
    try {
      // console.log("使用者: ",clientId,", noting : ",content ,", file: ",fileId," 更新筆記");  
      await Note.findOneAndUpdate({ fileId }, { content });
      io.emit('external-note-update', { fileId, content, clientId });
    } catch (err) {
      console.error('❌ 更新筆記失敗:', err);
    }
  });



});

server.listen(3000, () => {
  console.log('Server running on http://localhost:3000');
});
