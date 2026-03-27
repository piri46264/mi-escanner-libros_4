/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import { 
  Camera, 
  Plus, 
  Trash2, 
  ListFilter,
  Edit2, 
  Download, 
  Book as BookIcon, 
  Check, 
  X, 
  Loader2,
  Image as ImageIcon,
  ChevronRight,
  BookOpen,
  Cloud,
  Folder,
  ArrowLeft,
  Copy,
  AlertCircle,
  Info,
  ExternalLink
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { Book, OCRResult } from './types';
import { extractBookData } from './services/geminiService';
import { resizeImage } from './lib/imageUtils';

// --- Utility Functions ---

const saveToLocalStorage = (books: Book[]) => {
  localStorage.setItem('book_catalog', JSON.stringify(books));
};

const getFromLocalStorage = (): Book[] => {
  const saved = localStorage.getItem('book_catalog');
  return saved ? JSON.parse(saved) : [];
};

const exportToCSV = (books: Book[]) => {
  if (books.length === 0) return;
  
  const headers = ['ID', 'Título', 'Autor', 'Editorial', 'Fecha de Captura', 'Estado', 'Notas'];
  const rows = books.map(b => [
    b.id,
    `"${b.title.replace(/"/g, '""')}"`,
    `"${b.author.replace(/"/g, '""')}"`,
    `"${(b.editorial || '').replace(/"/g, '""')}"`,
    b.capturedAt,
    `"${(b.status || '').replace(/"/g, '""')}"`,
    `"${(b.notes || '').replace(/"/g, '""')}"`
  ]);
  
  const csvContent = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `catalogo_libros_${new Date().toISOString().split('T')[0]}.csv`);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
};

// --- Main Component ---

export default function App() {
  const [books, setBooks] = useState<Book[]>([]);
  const [isScanning, setIsScanning] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ current: number; total: number } | null>(null);
  const [currentImage, setCurrentImage] = useState<string | null>(null);
  const [editBook, setEditBook] = useState<Partial<Book> | null>(null);
  const [isEditingExisting, setIsEditingExisting] = useState(false);
  const [showScanner, setShowScanner] = useState(false);
  const [showGDrive, setShowGDrive] = useState(false);
  const [publicFolderUrl, setPublicFolderUrl] = useState('');
  const [gdriveFiles, setGDriveFiles] = useState<any[]>([]);
  const [isGDriveLoading, setIsGDriveLoading] = useState(false);
  const [gdriveError, setGdriveError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  
  // Auto-hide toast
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [toast]);
  
  // Body scroll lock when modal is open
  useEffect(() => {
    if (editBook) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = 'unset';
    }
    return () => { document.body.style.overflow = 'unset'; };
  }, [editBook]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const bulkInputRef = useRef<HTMLInputElement>(null);

  // Load initial data
  useEffect(() => {
    setBooks(getFromLocalStorage());
  }, []);

  // Save on change
  useEffect(() => {
    if (books.length > 0 || localStorage.getItem('book_catalog')) {
      saveToLocalStorage(books);
    }
  }, [books]);

  const extractFolderId = (url: string) => {
    // Matches standard folder URLs and sharing URLs
    const match = url.match(/folders\/([a-zA-Z0-9_-]+)|id=([a-zA-Z0-9_-]+)/);
    return match ? (match[1] || match[2]) : null;
  };

  const fetchGDriveFiles = async () => {
    setGdriveError(null);
    setGDriveFiles([]);
    const folderId = extractFolderId(publicFolderUrl);
    
    if (!folderId) {
      setGdriveError("Enlace no válido. Asegúrate de que sea un enlace de carpeta de Google Drive.");
      return;
    }

    setIsGDriveLoading(true);
    try {
      const apiKey = import.meta.env.VITE_GOOGLE_API_KEY || import.meta.env.VITE_GEMINI_API_KEY;
      const response = await fetch(`https://www.googleapis.com/drive/v3/files?q='${folderId}' in parents and (mimeType = 'application/vnd.google-apps.folder' or mimeType contains 'image/') and trashed = false&fields=files(id, name, mimeType, thumbnailLink)&pageSize=100&key=${apiKey}`);
      const data = await response.json();
      
      if (!response.ok) {
        throw new Error(data.error?.message || "Error al conectar con Google Drive");
      }
      
      if (data.files.length === 0) {
        setGdriveError("No se encontraron imágenes ni subcarpetas en este enlace.");
      } else {
        setGDriveFiles(data.files);
      }
    } catch (error: any) {
      setGdriveError(error.message);
      console.error("Error fetching GDrive files:", error);
    } finally {
      setIsGDriveLoading(false);
    }
  };

  const analyzeGDriveFolder = async () => {
    const imageFiles = gdriveFiles.filter(f => f.mimeType.startsWith('image/'));
    
    if (imageFiles.length === 0) {
      setToast({ message: "No se encontraron imágenes en esta carpeta.", type: 'error' });
      return;
    }

    setShowGDrive(false);
    setIsScanning(true);
    setBulkProgress({ current: 0, total: imageFiles.length });

    // Initial delay to let UI settle
    await new Promise(resolve => setTimeout(resolve, 1000));

    const newBooks: Book[] = [];
    const CHUNK_SIZE = 1;
    
    for (let i = 0; i < imageFiles.length; i += CHUNK_SIZE) {
      const chunk = imageFiles.slice(i, i + CHUNK_SIZE);
      setBulkProgress({ current: Math.min(i + CHUNK_SIZE, imageFiles.length), total: imageFiles.length });
      
      const chunkResults = await Promise.all(chunk.map(async (file) => {
        let retries = 3;
        while (retries > 0) {
          try {
            const apiKey = import.meta.env.VITE_GOOGLE_API_KEY || import.meta.env.VITE_GEMINI_API_KEY;
            const response = await fetch(`https://www.googleapis.com/drive/v3/files/${file.id}?alt=media&key=${apiKey}`);
            if (!response.ok) throw new Error(`Fetch failed with status ${response.status}`);
            const blob = await response.blob();
            const data = await new Promise<string>((resolve) => {
              const reader = new FileReader();
              reader.onloadend = () => resolve(reader.result as string);
              reader.readAsDataURL(blob);
            });
            const name = file.name;
            const resized = await resizeImage(data, 700);
            const result = await extractBookData(resized);
            return {
              id: crypto.randomUUID(),
              title: result.title || name,
              author: result.author || 'Desconocido',
              editorial: result.editorial || '',
              capturedAt: new Date().toLocaleString(),
              status: 'Bueno',
              notes: `Google Drive: ${name}`
            };
          } catch (error: any) {
            const isQuota = error.message.includes("Límite");
            if (isQuota) {
              setToast({ message: error.message, type: 'error' });
            }
            retries--;
            if (retries === 0) {
              console.error("Error processing GDrive file after retries:", file.name, error);
              return null;
            }
            console.warn(`GDrive fetch error for ${file.name}. Retrying... (${retries} left)`);
            await new Promise(resolve => setTimeout(resolve, 2000));
          }
        }
        return null;
      }));

      chunkResults.forEach(book => {
        if (book) newBooks.push(book as Book);
      });

      // Longer delay between chunks to avoid hitting limits
      if (i + CHUNK_SIZE < imageFiles.length) {
        await new Promise(resolve => setTimeout(resolve, 4000));
      }
    }

    setBooks(prev => [...newBooks, ...prev]);
    setIsScanning(false);
    setBulkProgress(null);
  };

  const processFile = async (file: File): Promise<Book | null> => {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = async () => {
        const base64 = reader.result as string;
        try {
          const resized = await resizeImage(base64, 700);
          const result = await extractBookData(resized);
          resolve({
            id: crypto.randomUUID(),
            title: result.title || file.name,
            author: result.author || 'Desconocido',
            editorial: result.editorial || '',
            capturedAt: new Date().toLocaleString(),
            status: 'Bueno',
            notes: `Procesado por lote: ${file.name}`
          });
        } catch (error: any) {
          console.error("Error processing file:", file.name, error);
          if (error.message.includes("Límite")) {
            setToast({ message: error.message, type: 'error' });
          }
          resolve(null);
        }
      };
      reader.readAsDataURL(file);
    });
  };

  const handleBulkUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const allFiles = Array.from(e.target.files || []) as File[];
    const files = allFiles.filter(f => f.type.startsWith('image/'));
    
    if (files.length === 0) return;

    setBulkProgress({ current: 0, total: files.length });
    setIsScanning(true);

    // Initial delay to let UI settle
    await new Promise(resolve => setTimeout(resolve, 1000));

    const newBooks: Book[] = [];
    const CHUNK_SIZE = 1;
    
    for (let i = 0; i < files.length; i += CHUNK_SIZE) {
      const chunk = files.slice(i, i + CHUNK_SIZE);
      setBulkProgress({ current: Math.min(i + CHUNK_SIZE, files.length), total: files.length });
      
      const results = await Promise.all(chunk.map(file => processFile(file)));
      results.forEach(book => {
        if (book) newBooks.push(book);
      });

      // Longer delay between chunks to avoid hitting limits
      if (i + CHUNK_SIZE < files.length) {
        await new Promise(resolve => setTimeout(resolve, 4000));
      }
    }

    setBooks(prev => [...newBooks, ...prev]);
    setIsScanning(false);
    setBulkProgress(null);
    if (bulkInputRef.current) bulkInputRef.current.value = '';
  };

  const handleCapture = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onloadend = async () => {
      const base64 = reader.result as string;
      setCurrentImage(base64);
      setIsScanning(true);
      setShowScanner(false);

      try {
        const resized = await resizeImage(base64, 1000);
        const result = await extractBookData(resized);
        setEditBook({
          id: crypto.randomUUID(),
          title: result.title || '',
          author: result.author || '',
          editorial: result.editorial || '',
          capturedAt: new Date().toLocaleString(),
          status: 'Bueno',
          notes: ''
        });
        setIsEditingExisting(false);
      } catch (error: any) {
        console.error("OCR Error:", error);
        setToast({ 
          message: error.message.includes("Límite") ? error.message : "Error al escanear. Inténtalo de nuevo.", 
          type: 'error' 
        });
        setEditBook({
          id: crypto.randomUUID(),
          title: '',
          author: '',
          editorial: '',
          capturedAt: new Date().toLocaleString(),
          status: 'Bueno',
          notes: ''
        });
        setIsEditingExisting(false);
      } finally {
        setIsScanning(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveBook = () => {
    if (!editBook || !editBook.title) return;

    if (isEditingExisting) {
      setBooks(prev => prev.map(b => b.id === editBook.id ? editBook as Book : b));
      setToast({ message: 'Libro actualizado', type: 'success' });
    } else {
      setBooks(prev => [editBook as Book, ...prev]);
      setToast({ message: 'Libro añadido al catálogo', type: 'success' });
    }
    
    setEditBook(null);
    setCurrentImage(null);
  };

  const handleDeleteBook = (id: string) => {
    setConfirmDeleteId(id);
  };

  const confirmDelete = () => {
    if (confirmDeleteId) {
      setBooks(prev => prev.filter(b => b.id !== confirmDeleteId));
      setConfirmDeleteId(null);
      setToast({ message: 'Libro eliminado', type: 'success' });
    }
  };

  const copyToClipboard = (book: Book) => {
    const text = `📚 Título: ${book.title}
✍️ Autor: ${book.author}
Precio a consultar. Todos los libros en buen estado.`;

    navigator.clipboard.writeText(text).then(() => {
      setToast({ message: '¡Datos copiados!', type: 'success' });
    }).catch(err => {
      console.error('Error al copiar: ', err);
      setToast({ message: 'Error al copiar al portapapeles', type: 'error' });
    });
  };

  const copyAllToClipboard = () => {
    if (books.length === 0) return;
    
    const text = `📋 CATÁLOGO DE LIBROS EN VENTA\n\n` + 
      books.map((book) => {
        return `📚 Título: ${book.title}\n✍️ Autor: ${book.author}`;
      }).join('\n\n') + 
      `\n\nPrecio a consultar. Todos los libros en buen estado.`;

    navigator.clipboard.writeText(text).then(() => {
      setToast({ message: '¡Catálogo copiado!', type: 'success' });
    }).catch(err => {
      console.error('Error al copiar: ', err);
      setToast({ message: 'Error al copiar al portapapeles', type: 'error' });
    });
  };

  const startEdit = (book: Book) => {
    setEditBook(book);
    setIsEditingExisting(true);
  };

  const removeDuplicates = () => {
    const seen = new Set<string>();
    const uniqueBooks: Book[] = [];
    let removedCount = 0;

    books.forEach(book => {
      const key = `${book.title.trim().toLowerCase()}|${book.author.trim().toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        uniqueBooks.push(book);
      } else {
        removedCount++;
      }
    });

    if (removedCount > 0) {
      setBooks(uniqueBooks);
      setToast({ message: `Se eliminaron ${removedCount} libros repetidos`, type: 'success' });
    } else {
      setToast({ message: 'No se encontraron libros repetidos', type: 'info' });
    }
  };

  return (
    <div className="min-h-screen bg-[#f5f5f5] text-[#1a1a1a] font-sans pb-20">
      {/* Header */}
      <header className="bg-white border-b border-gray-200 px-6 py-4 sticky top-0 z-10 flex justify-between items-center">
        <div className="flex items-center gap-3">
          <BookOpen className="w-6 h-6 text-blue-600" />
          <div className="flex flex-col">
            <h1 className="text-xl font-bold tracking-tight leading-none">BookScan Pro</h1>
            {books.length > 0 && (
              <span className="text-[10px] font-bold text-blue-500 uppercase tracking-widest mt-1">
                {books.length} {books.length === 1 ? 'Libro' : 'Libros'}
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button 
            onClick={() => setShowGDrive(true)}
            className="p-2 hover:bg-gray-100 rounded-full transition-colors flex items-center gap-2 text-sm font-medium text-gray-600"
            title="Google Drive"
          >
            <Cloud className="w-5 h-5 text-blue-500" />
            <span className="hidden sm:inline">Drive</span>
          </button>
          <button 
            onClick={() => bulkInputRef.current?.click()}
            className="p-2 hover:bg-gray-100 rounded-full transition-colors flex items-center gap-2 text-sm font-medium text-gray-600"
            title="Analizar carpeta"
          >
            <ImageIcon className="w-5 h-5" />
            <span className="hidden sm:inline">Lote</span>
          </button>
          <button 
            onClick={() => removeDuplicates()}
            disabled={books.length === 0}
            className="p-2 hover:bg-gray-100 rounded-full transition-colors disabled:opacity-30 flex items-center gap-2 text-sm font-medium text-gray-600"
            title="Limpiar repetidos"
          >
            <ListFilter className="w-5 h-5 text-orange-500" />
            <span className="hidden sm:inline">Limpiar</span>
          </button>
          <button 
            onClick={() => copyAllToClipboard()}
            disabled={books.length === 0}
            className="p-2 hover:bg-gray-100 rounded-full transition-colors disabled:opacity-30 flex items-center gap-2 text-sm font-medium text-gray-600"
            title="Copiar todo para venta"
          >
            <Copy className="w-5 h-5 text-green-600" />
            <span className="hidden sm:inline">Copiar Todo</span>
          </button>
          <button 
            onClick={() => exportToCSV(books)}
            disabled={books.length === 0}
            className="p-2 hover:bg-gray-100 rounded-full transition-colors disabled:opacity-30"
            title="Exportar CSV"
          >
            <Download className="w-5 h-5" />
          </button>
        </div>
      </header>

      <main className="max-w-2xl mx-auto p-6">
        {/* Empty State */}
        {books.length === 0 && !editBook && !isScanning && (
          <motion.div 
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="text-center py-20"
          >
            <div className="bg-white w-20 h-20 rounded-full flex items-center justify-center mx-auto mb-6 shadow-sm border border-gray-100">
              <BookIcon className="w-10 h-10 text-gray-300" />
            </div>
            <h2 className="text-2xl font-semibold mb-2">Tu catálogo está vacío</h2>
            <p className="text-gray-500 mb-8">Escanea tu primer libro o sube una carpeta para empezar.</p>
            <div className="flex flex-col sm:flex-row gap-4 justify-center">
              <button 
                onClick={() => fileInputRef.current?.click()}
                className="bg-blue-600 text-white px-8 py-3 rounded-xl font-bold flex items-center justify-center gap-2 shadow-lg shadow-blue-100"
              >
                <Camera className="w-5 h-5" />
                Escanear Libro
              </button>
              <button 
                onClick={() => bulkInputRef.current?.click()}
                className="bg-white text-gray-700 border border-gray-200 px-8 py-3 rounded-xl font-bold flex items-center justify-center gap-2"
              >
                <ImageIcon className="w-5 h-5" />
                Subir Carpeta
              </button>
              <button 
                onClick={() => setShowGDrive(true)}
                className="bg-white text-gray-700 border border-gray-200 px-8 py-3 rounded-xl font-bold flex items-center justify-center gap-2"
              >
                <Cloud className="w-5 h-5 text-blue-500" />
                Google Drive
              </button>
            </div>
          </motion.div>
        )}

        {/* Catalog List */}
        {books.length > 0 && (
          <div className="flex justify-between items-center mb-4 px-1">
            <h3 className="text-sm font-bold text-gray-400 uppercase tracking-widest">
              Catálogo ({books.length})
            </h3>
          </div>
        )}
        <div className="space-y-4">
          <AnimatePresence>
            {books.map((book) => (
              <motion.div
                key={book.id}
                layout
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                className="bg-white p-4 rounded-2xl shadow-sm border border-gray-100 flex justify-between items-center group"
              >
                <div className="flex-1 min-w-0">
                  <h3 className="font-bold text-lg truncate">{book.title}</h3>
                  <p className="text-gray-500 text-sm truncate">{book.author}</p>
                  {book.editorial && (
                    <p className="text-gray-400 text-xs truncate italic">Ed. {book.editorial}</p>
                  )}
                  <div className="flex gap-2 mt-2">
                    <span className="text-[10px] uppercase tracking-wider font-semibold bg-blue-50 text-blue-600 px-2 py-0.5 rounded">
                      {book.status}
                    </span>
                    <span className="text-[10px] uppercase tracking-wider font-semibold text-gray-400">
                      {book.capturedAt.split(',')[0]}
                    </span>
                  </div>
                </div>
                <div className="flex gap-1 ml-4">
                  <button 
                    onClick={() => copyToClipboard(book)}
                    className="p-2 hover:bg-gray-50 rounded-full text-gray-400 hover:text-green-600 transition-colors"
                    title="Copiar para venta"
                  >
                    <Copy className="w-4 h-4" />
                  </button>
                  <button 
                    onClick={() => startEdit(book)}
                    className="p-2 hover:bg-gray-50 rounded-full text-gray-400 hover:text-blue-600 transition-colors"
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                  <button 
                    onClick={() => handleDeleteBook(book.id)}
                    className="p-2 hover:bg-gray-50 rounded-full text-gray-400 hover:text-red-600 transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      </main>

      {/* Floating Action Button */}
      {!editBook && !isScanning && (
        <motion.button
          whileHover={{ scale: 1.05 }}
          whileTap={{ scale: 0.95 }}
          onClick={() => fileInputRef.current?.click()}
          className="fixed bottom-8 right-8 w-16 h-16 bg-blue-600 text-white rounded-full shadow-xl flex items-center justify-center z-20"
        >
          <Camera className="w-7 h-7" />
        </motion.button>
      )}

      {/* Hidden File Inputs */}
      <input 
        type="file" 
        ref={fileInputRef}
        onChange={handleCapture}
        accept="image/*"
        capture="environment"
        className="hidden"
      />
      <input 
        type="file" 
        ref={bulkInputRef}
        onChange={handleBulkUpload}
        accept="image/*"
        {...{ webkitdirectory: "", directory: "" }}
        className="hidden"
      />

      {/* Google Drive Modal */}
      <AnimatePresence>
        {showGDrive && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          >
            <motion.div 
              initial={{ scale: 0.9, y: 20 }}
              animate={{ scale: 1, y: 0 }}
              className="bg-white w-full max-w-lg rounded-3xl shadow-2xl flex flex-col max-h-[90vh] overflow-y-auto scrollbar-thin scrollbar-thumb-gray-200"
            >
              <div className="p-6 border-b border-gray-100 flex items-center justify-between bg-gray-50/50">
                <div className="flex items-center gap-3">
                  <Cloud className="w-6 h-6 text-blue-500" />
                  <div>
                    <h2 className="font-bold text-lg">Google Drive Público</h2>
                    <p className="text-xs text-gray-500">Pega el enlace de tu carpeta pública</p>
                  </div>
                </div>
                <button 
                  onClick={() => setShowGDrive(false)}
                  className="p-2 hover:bg-gray-200 rounded-full transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 space-y-4">
                <div className="space-y-2">
                  <label className="text-[11px] uppercase tracking-wider font-bold text-gray-400">Enlace de la carpeta</label>
                  <div className="flex gap-2">
                    <input 
                      type="text"
                      value={publicFolderUrl}
                      onChange={e => setPublicFolderUrl(e.target.value)}
                      placeholder="https://drive.google.com/drive/folders/..."
                      className="flex-1 bg-gray-50 border-none rounded-xl p-4 focus:ring-2 focus:ring-blue-500 transition-all font-medium text-sm"
                    />
                    <button 
                      onClick={fetchGDriveFiles}
                      disabled={isGDriveLoading || !publicFolderUrl}
                      className="bg-blue-600 text-white px-6 rounded-xl font-bold disabled:opacity-50"
                    >
                      {isGDriveLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : 'Ver'}
                    </button>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto border border-gray-100 rounded-2xl bg-white">
                  {isGDriveLoading ? (
                    <div className="flex flex-col items-center justify-center py-10 text-gray-400">
                      <Loader2 className="w-8 h-8 animate-spin mb-2" />
                      <p className="text-sm">Cargando archivos...</p>
                    </div>
                  ) : gdriveError ? (
                    <div className="text-center py-10 px-6 text-red-500 bg-red-50/50 h-full flex flex-col items-center justify-center">
                      <X className="w-10 h-10 mb-2 opacity-50" />
                      <p className="text-sm font-medium">{gdriveError}</p>
                    </div>
                  ) : gdriveFiles.length === 0 ? (
                    <div className="text-center py-10 text-gray-400 h-full flex flex-col items-center justify-center">
                      <Folder className="w-10 h-10 mx-auto mb-2 opacity-20" />
                      <p className="text-sm">Introduce un enlace y pulsa "Ver"</p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-1 p-2">
                      {gdriveFiles.map(file => (
                        <div
                          key={file.id}
                          className="flex items-center gap-3 p-3 bg-gray-50/50 rounded-xl text-left"
                        >
                          <div className="w-10 h-10 rounded-lg bg-gray-100 flex items-center justify-center flex-shrink-0">
                            {file.mimeType === 'application/vnd.google-apps.folder' ? (
                              <Folder className="w-5 h-5 text-amber-400 fill-amber-400" />
                            ) : file.thumbnailLink ? (
                              <img src={file.thumbnailLink} alt="" className="w-full h-full object-cover rounded-lg" referrerPolicy="no-referrer" />
                            ) : (
                              <ImageIcon className="w-5 h-5 text-blue-400" />
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="font-medium text-sm truncate">{file.name}</p>
                            <p className="text-[10px] text-gray-400 uppercase tracking-wider">
                              {file.mimeType === 'application/vnd.google-apps.folder' ? 'Carpeta' : 'Imagen'}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="p-6 border-t border-gray-100 bg-gray-50/50 flex gap-3">
                <button 
                  onClick={() => setShowGDrive(false)}
                  className="flex-1 py-3 border border-gray-200 rounded-xl font-bold text-gray-600 hover:bg-gray-100 transition-colors"
                >
                  Cerrar
                </button>
                <button 
                  onClick={analyzeGDriveFolder}
                  disabled={isGDriveLoading || gdriveFiles.filter(f => f.mimeType.startsWith('image/')).length === 0}
                  className="flex-1 py-3 bg-blue-600 text-white rounded-xl font-bold shadow-lg shadow-blue-100 disabled:opacity-50 disabled:shadow-none transition-all"
                >
                  Analizar Imágenes
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Scanning Overlay */}
      <AnimatePresence>
        {isScanning && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex flex-col items-center justify-center p-6 text-white"
          >
            {bulkProgress ? (
              <div className="text-center w-full max-w-xs">
                <div className="relative w-32 h-32 mx-auto mb-8">
                  <svg className="w-full h-full" viewBox="0 0 100 100">
                    <circle 
                      cx="50" cy="50" r="45" 
                      fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth="8" 
                    />
                    <circle 
                      cx="50" cy="50" r="45" 
                      fill="none" stroke="#3b82f6" strokeWidth="8" 
                      strokeDasharray={283}
                      strokeDashoffset={283 - (283 * bulkProgress.current) / bulkProgress.total}
                      strokeLinecap="round"
                      className="transition-all duration-500"
                    />
                  </svg>
                  <div className="absolute inset-0 flex items-center justify-center font-bold text-2xl">
                    {Math.round((bulkProgress.current / bulkProgress.total) * 100)}%
                  </div>
                </div>
                <h2 className="text-xl font-medium">Procesando lote...</h2>
                <p className="text-gray-400 mt-2">Libro {bulkProgress.current} de {bulkProgress.total}</p>
              </div>
            ) : (
              <>
                {currentImage && (
                  <img 
                    src={currentImage} 
                    alt="Scanning" 
                    className="w-full max-w-xs aspect-[3/4] object-cover rounded-2xl mb-8 shadow-2xl border-2 border-blue-500"
                  />
                )}
                <Loader2 className="w-10 h-10 animate-spin text-blue-500 mb-4" />
                <h2 className="text-xl font-medium">Analizando libro...</h2>
                <p className="text-gray-400 mt-2 text-center">Extrayendo título y autor automáticamente</p>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Edit/Confirm Modal */}
      <AnimatePresence>
        {editBook && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 sm:p-6"
          >
            <motion.div 
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="bg-white w-full max-w-lg rounded-[32px] p-6 sm:p-8 shadow-2xl flex flex-col max-h-[90vh] overflow-y-auto scrollbar-thin scrollbar-thumb-gray-200"
            >
              <div className="flex justify-between items-center mb-6 flex-shrink-0">
                <h2 className="text-2xl font-bold text-gray-900">
                  {isEditingExisting ? 'Editar Libro' : 'Confirmar Datos'}
                </h2>
                <button 
                  onClick={() => { setEditBook(null); setCurrentImage(null); }}
                  className="p-2 hover:bg-gray-100 rounded-full"
                >
                  <X className="w-6 h-6" />
                </button>
              </div>

              <div className="space-y-6 overflow-y-auto pr-4 -mr-4 flex-1 min-h-0 scrollbar-thin scrollbar-thumb-gray-300 scrollbar-track-transparent pb-6">
                <div>
                  <label className="block text-[11px] uppercase tracking-wider font-bold text-gray-600 mb-2">Título del Libro</label>
                  <input 
                    type="text"
                    value={editBook.title || ''}
                    onChange={e => setEditBook({ ...editBook, title: e.target.value })}
                    className="w-full bg-gray-50 border-none rounded-xl p-4 focus:ring-2 focus:ring-blue-500 transition-all font-medium text-lg text-gray-900"
                    placeholder="Ej: Cien años de soledad"
                  />
                </div>

                <div>
                  <label className="block text-[11px] uppercase tracking-wider font-bold text-gray-600 mb-2">Autor</label>
                  <input 
                    type="text"
                    value={editBook.author || ''}
                    onChange={e => setEditBook({ ...editBook, author: e.target.value })}
                    className="w-full bg-gray-50 border-none rounded-xl p-4 focus:ring-2 focus:ring-blue-500 transition-all font-medium text-gray-900"
                    placeholder="Ej: Gabriel García Márquez"
                  />
                </div>

                <div>
                  <label className="block text-[11px] uppercase tracking-wider font-bold text-gray-600 mb-2">Editorial</label>
                  <input 
                    type="text"
                    value={editBook.editorial || ''}
                    onChange={e => setEditBook({ ...editBook, editorial: e.target.value })}
                    className="w-full bg-gray-50 border-none rounded-xl p-4 focus:ring-2 focus:ring-blue-500 transition-all font-medium text-gray-900"
                    placeholder="Ej: Sudamericana"
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[11px] uppercase tracking-wider font-bold text-gray-600 mb-2">Estado</label>
                    <select 
                      value={editBook.status}
                      onChange={e => setEditBook({ ...editBook, status: e.target.value })}
                      className="w-full bg-gray-50 border-none rounded-xl p-4 focus:ring-2 focus:ring-blue-500 transition-all font-medium appearance-none text-gray-900"
                    >
                      <option>Nuevo</option>
                      <option>Como nuevo</option>
                      <option>Bueno</option>
                      <option>Aceptable</option>
                      <option>Desgastado</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] uppercase tracking-wider font-bold text-gray-600 mb-2">Capturado el</label>
                    <div className="w-full bg-gray-100 text-gray-600 rounded-xl p-4 font-medium text-sm">
                      {editBook.capturedAt?.split(',')[0]}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] uppercase tracking-wider font-bold text-gray-600 mb-2">Notas (Opcional)</label>
                  <textarea 
                    value={editBook.notes || ''}
                    onChange={e => setEditBook({ ...editBook, notes: e.target.value })}
                    className="w-full bg-gray-50 border-none rounded-xl p-4 focus:ring-2 focus:ring-blue-500 transition-all font-medium h-24 resize-none text-gray-900"
                    placeholder="Detalles sobre el estado, edición, etc."
                  />
                </div>
              </div>

              <div className="pt-6 mt-auto flex-shrink-0">
                <button 
                  onClick={handleSaveBook}
                  disabled={!editBook.title}
                  className="w-full bg-blue-600 text-white py-4 rounded-2xl font-bold text-lg shadow-lg shadow-blue-200 hover:bg-blue-700 transition-all disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  <Check className="w-5 h-5" />
                  {isEditingExisting ? 'Guardar Cambios' : 'Añadir al Catálogo'}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Custom Confirmation Modal */}
      <AnimatePresence>
        {confirmDeleteId && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[60] flex items-center justify-center p-4"
          >
            <motion.div 
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="bg-white w-full max-w-sm rounded-[24px] p-6 shadow-2xl text-center"
            >
              <div className="w-16 h-16 bg-red-50 text-red-600 rounded-full flex items-center justify-center mx-auto mb-4">
                <Trash2 className="w-8 h-8" />
              </div>
              <h3 className="text-xl font-bold text-gray-900 mb-2">¿Eliminar libro?</h3>
              <p className="text-gray-500 mb-6">Esta acción no se puede deshacer.</p>
              <div className="flex gap-3">
                <button 
                  onClick={() => setConfirmDeleteId(null)}
                  className="flex-1 py-3 px-4 bg-gray-100 text-gray-700 rounded-xl font-bold hover:bg-gray-200 transition-colors"
                >
                  Cancelar
                </button>
                <button 
                  onClick={confirmDelete}
                  className="flex-1 py-3 px-4 bg-red-600 text-white rounded-xl font-bold hover:bg-red-700 transition-colors shadow-lg shadow-red-100"
                >
                  Eliminar
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Toast Notification */}
      <AnimatePresence>
        {toast && (
          <motion.div 
            initial={{ opacity: 0, y: 50 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 50 }}
            className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[70] w-max max-w-[90vw]"
          >
            <div className={`px-6 py-3 rounded-full shadow-xl flex items-center gap-3 border ${
              toast.type === 'success' 
                ? 'bg-white border-green-100 text-green-700' 
                : 'bg-white border-red-100 text-red-700'
            }`}>
              {toast.type === 'success' ? <Check className="w-5 h-5" /> : <AlertCircle className="w-5 h-5" />}
              <span className="font-bold text-sm">{toast.message}</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
