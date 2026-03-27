export interface Book {
  id: string;
  title: string;
  author: string;
  editorial?: string;
  capturedAt: string;
  status?: string;
  notes?: string;
}

export interface OCRResult {
  title: string;
  author: string;
  editorial?: string;
}
