const mongoose = require('mongoose');

const NoteSchema = new mongoose.Schema(
  {
    fileId: { type: mongoose.Schema.Types.ObjectId, ref: 'File', required: true },
    content: { type: String, default: '' },
  },
  { timestamps: true }
);

const Note = mongoose.model('Note', NoteSchema);
module.exports = Note;
