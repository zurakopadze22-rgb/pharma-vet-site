import { db } from '../firebase';
import { 
  collection, 
  doc, 
  setDoc, 
  getDoc,
  deleteDoc, 
  onSnapshot 
} from 'firebase/firestore';
import { blogArticles as initialArticles } from '../data/blogData';

const STORAGE_KEY = 'pharmavet_custom_blogs';
const COLLECTION_NAME = 'blogs';

// In-memory cache of blogs
let cachedArticles = [];

// Helper to safely load cached articles from localStorage
const loadLocalCache = () => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return initialArticles;
    const customArticles = JSON.parse(raw);
    if (!Array.isArray(customArticles) || customArticles.length === 0) return initialArticles;

    const map = new Map();
    initialArticles.forEach(item => map.set(String(item.id), item));
    customArticles.forEach(item => map.set(String(item.id), item));

    return Array.from(map.values()).sort((a, b) => new Date(b.date) - new Date(a.date));
  } catch (e) {
    console.error("Error reading blogs from localStorage:", e);
    return initialArticles;
  }
};

// Initialize cache
cachedArticles = loadLocalCache();

// 🔄 Setup Firebase Real-time Listener
let isListenerAttached = false;

export const initBlogFirestoreListener = () => {
  if (isListenerAttached) return;
  isListenerAttached = true;

  try {
    const blogsCollection = collection(db, COLLECTION_NAME);
    onSnapshot(blogsCollection, (snapshot) => {
      const firestoreArticles = snapshot.docs.map(docSnap => ({
        ...docSnap.data(),
        id: docSnap.id
      }));

      // Combine with initial articles if Firestore has subset, or use Firestore as source of truth
      const map = new Map();
      initialArticles.forEach(item => map.set(String(item.id), item));
      firestoreArticles.forEach(item => map.set(String(item.id), item));

      const merged = Array.from(map.values()).sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
      cachedArticles = merged;

      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
      } catch (err) {
        console.warn("Could not cache blogs to localStorage:", err);
      }

      window.dispatchEvent(new Event('pharmavet_blogs_updated'));
    }, (error) => {
      console.error("Firebase Firestore blogs listener error:", error);
    });
  } catch (err) {
    console.error("Error initializing blogs Firestore listener:", err);
  }
};

// Start listener immediately on load
if (typeof window !== 'undefined') {
  initBlogFirestoreListener();
}

export const getStoredArticles = () => {
  if (cachedArticles && cachedArticles.length > 0) {
    return cachedArticles;
  }
  return loadLocalCache();
};

export const saveArticles = (articles) => {
  try {
    cachedArticles = articles;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(articles));
    window.dispatchEvent(new Event('pharmavet_blogs_updated'));
  } catch (e) {
    console.error("Error saving blogs to cache:", e);
  }
};

export const addOrUpdateArticle = async (articleData) => {
  const current = getStoredArticles();
  let targetId = articleData.id ? String(articleData.id) : null;
  
  if (!targetId) {
    targetId = `blog_${Date.now()}`;
  }

  const slug = articleData.slug || (articleData.title?.GE || 'blog')
    .toLowerCase()
    .replace(/[^a-z0-9ge-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || targetId;

  const newArticle = {
    ...articleData,
    id: targetId,
    slug,
    date: articleData.date || new Date().toISOString().split('T')[0]
  };

  // 1. Update local cache immediately
  const existingIndex = current.findIndex(item => String(item.id) === targetId);
  let updated;
  if (existingIndex >= 0) {
    updated = current.map(item => String(item.id) === targetId ? newArticle : item);
  } else {
    updated = [newArticle, ...current];
  }
  saveArticles(updated);

  // 2. Save directly to Firebase Firestore
  try {
    const docRef = doc(db, COLLECTION_NAME, targetId);
    await setDoc(docRef, newArticle, { merge: true });
  } catch (error) {
    console.error("Error saving blog to Firebase Firestore:", error);
    throw error;
  }

  return updated;
};

export const deleteArticle = async (articleId) => {
  const targetId = String(articleId);
  const current = getStoredArticles();
  const updated = current.filter(item => String(item.id) !== targetId);
  
  // 1. Update local cache immediately
  saveArticles(updated);

  // 2. Delete from Firebase Firestore
  try {
    const docRef = doc(db, COLLECTION_NAME, targetId);
    await deleteDoc(docRef);
  } catch (error) {
    console.error("Error deleting blog from Firebase Firestore:", error);
    throw error;
  }

  return updated;
};

// Function to upload missing initial static articles to Firebase Firestore safely without overwriting
export const seedInitialBlogsToFirebase = async (onProgress) => {
  let uploadedCount = 0;
  let skippedCount = 0;
  for (const article of initialArticles) {
    try {
      const docId = String(article.id);
      const docRef = doc(db, COLLECTION_NAME, docId);
      const docSnap = await getDoc(docRef);
      
      // If it already exists in the database, keep the database version
      if (docSnap.exists()) {
        skippedCount++;
        continue;
      }

      await setDoc(docRef, {
        ...article,
        id: docId
      });
      uploadedCount++;
      if (onProgress) onProgress(uploadedCount, initialArticles.length);
    } catch (err) {
      console.error(`Error uploading article ${article.id} to Firestore:`, err);
    }
  }
  return { uploadedCount, skippedCount, total: initialArticles.length };
};
