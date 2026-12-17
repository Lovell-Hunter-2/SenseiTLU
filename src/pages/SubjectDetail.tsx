import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { doc, getDoc, collection, query, where, onSnapshot, addDoc, updateDoc, serverTimestamp, deleteDoc, limit, orderBy, getDocs } from 'firebase/firestore';
import { Book, FileText, Presentation, FileQuestion, Folder, Plus, ExternalLink, Zap, Trash2, Edit2, ChevronDown, ChevronUp, Link as LinkIcon, ClipboardList, ScrollText, Lightbulb, Sigma, X, LayoutTemplate, Lock, LogIn, Bot, Sparkles, Flag, Search, Pin, Eye, RefreshCw } from 'lucide-react';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { logActivityEvent, logSubjectDocumentView, isLikelyBot } from '../useActivityLogger';
import { getVietnamDateString, logFirestoreWrite, logFirestoreDelete, logDocumentView } from '../services/analyticsService';
import { getCachedData, setCachedData, invalidateCache, CacheTTL } from '../services/cacheService';
import { getStaticSubjects, getStaticDocuments } from '../services/catalogService';
import { SideBannerColumn } from '../components/SideBanners';
import MobileHorizontalBanner from '../components/MobileHorizontalBanner';
import { incrementDocViewCounter, useBannerConfig } from '../hooks/useBannerConfig';
import { ChristmasCardSticker, ChristmasSnowCap, SantaHatSvg, SantaSleighSvg } from '../components/ChristmasDecorations';

const typeIcons: Record<string, React.ElementType> = {
  'Chatbot': Bot,
  'Giáo trình': Book,
  'Slide': Presentation,
  'Đề cương': FileText,
  'File trắc nghiệm': FileQuestion,
  'Bài tập': ClipboardList,
  'Đề thi mẫu': ScrollText,
  'Tips': Lightbulb,
  'Công thức': Sigma,
  'Khác': Folder
};

export default function SubjectDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [subject, setSubject] = useState<any>(null);
  const [documents, setDocuments] = useState<any[]>([]);
  const [docLimit, setDocLimit] = useState(50);
  const { isAdmin, user, login, loading } = useAuth();
  const bannerConfig = useBannerConfig();
  const isChristmas = bannerConfig.webTheme === 'christmas';
  
  // Admin stats state
  const [subjectStats, setSubjectStats] = useState<{ today: number; total: number }>({ today: 0, total: 0 });
  const [docStatsMap, setDocStatsMap] = useState<Record<string, { today: number; total: number }>>({});
  
  // Search state
  const [allSubjects, setAllSubjects] = useState<any[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  
  // Modal state
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [uploadMode, setUploadMode] = useState<'file' | 'folder'>('file');
  const [newDoc, setNewDoc] = useState({ title: '', type: 'Giáo trình', url: '', chapter: '', isHidden: false });
  const [folderItems, setFolderItems] = useState([{ title: '', url: '' }]);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [editingDocId, setEditingDocId] = useState<string | null>(null);

  // Report State
  const [reportDocId, setReportDocId] = useState<string | null>(null);
  const [reportDocTitle, setReportDocTitle] = useState<string>('');
  const [reportReason, setReportReason] = useState('');
  const [isSubmittingReport, setIsSubmittingReport] = useState(false);

  // Document Viewer State
  const [selectedDocument, setSelectedDocument] = useState<{title: string, url: string} | null>(null);
  const [showChoiceModal, setShowChoiceModal] = useState(false);
  const [showIframeModal, setShowIframeModal] = useState(false);

  const recordDocumentRead = (docItem: any, subItemTitle?: string) => {
    if (!subject || !docItem || isLikelyBot()) return;
    const isFolder = Boolean(docItem.isFolder && docItem.id);
    const customDocId = isFolder ? `folder_${docItem.id}` : undefined;
    const displayTitle = isFolder && docItem.chapter
      ? `${docItem.title} (${docItem.chapter})`
      : docItem.title;

    logDocumentView(displayTitle, subject.name, customDocId).then((counted) => {
      if (counted && docItem.id) {
        setDocStatsMap(prev => {
          const cur = prev[docItem.id] || { today: 0, total: 0 };
          return {
            ...prev,
            [docItem.id]: {
              today: cur.today + 1,
              total: cur.total + 1,
            },
          };
        });
      }
    });

    if (user) {
      const activityTitle = subItemTitle ? `${docItem.title} - ${subItemTitle}` : displayTitle;
      logSubjectDocumentView(user.uid, subject.id, subject.name, activityTitle, window.location.pathname, true, customDocId);
    }
  };

  const handleDocumentClick = (e: React.MouseEvent, title: string, url: string, docItem?: any) => {
    e.preventDefault();
    incrementDocViewCounter();
    setSelectedDocument({ title, url });
    recordDocumentRead(docItem || { title }, docItem?.isFolder ? title : undefined);
    setShowChoiceModal(true);
  };

  const getEmbedUrl = (url: string) => {
    if (!url) return '';
    try {
      if (url.includes('drive.google.com/file/d/')) {
        const match = url.match(/\/file\/d\/([a-zA-Z0-9-_]+)/);
        if (match) return `https://drive.google.com/file/d/${match[1]}/preview`;
      }
      if (url.includes('docs.google.com/presentation/d/')) {
        const match = url.match(/\/presentation\/d\/([a-zA-Z0-9-_]+)/);
        if (match) return `https://docs.google.com/presentation/d/${match[1]}/preview`;
      }
      if (url.includes('docs.google.com/document/d/')) {
        const match = url.match(/\/document\/d\/([a-zA-Z0-9-_]+)/);
        if (match) return `https://docs.google.com/document/d/${match[1]}/preview`;
      }
      if (url.includes('docs.google.com/spreadsheets/d/')) {
        const match = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
        if (match) return `https://docs.google.com/spreadsheets/d/${match[1]}/preview`;
      }
    } catch(e) {
      console.error(e);
    }
    return url;
  };

  // Drive Auto Import State
  const [folderInputMode, setFolderInputMode] = useState<'manual' | 'auto'>('manual');
  const [driveFolderUrl, setDriveFolderUrl] = useState('');
  const [isScanningDrive, setIsScanningDrive] = useState(false);
  const [driveApiKey, setDriveApiKey] = useState(localStorage.getItem('driveApiKey') || (import.meta as any).env.VITE_GOOGLE_DRIVE_API_KEY || '');
  const [showDriveApiInput, setShowDriveApiInput] = useState(!driveApiKey);
  const [userPermissions, setUserPermissions] = useState<any[]>([]);

  // Load all subjects for search (Cache-First: saves 50-100 reads per view)
  useEffect(() => {
    // 1. Try home_subjects_list_v2 or all_subjects_search first (0 reads!)
    const cachedSubs = getCachedData<any[]>('home_subjects_list_v2') || getCachedData<any[]>('all_subjects_search');
    if (cachedSubs && Array.isArray(cachedSubs) && cachedSubs.length > 0) {
      setAllSubjects(cachedSubs);
      return;
    }

    // 2. Fallback to localStorage sensei_cached_subjects
    try {
      const localSubs = localStorage.getItem("sensei_cached_subjects") || localStorage.getItem("cachedSubjects");
      if (localSubs) {
        const parsed = JSON.parse(localSubs);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setAllSubjects(parsed);
          setCachedData('home_subjects_list_v2', parsed, CacheTTL.VERY_LONG);
          return;
        }
      }
    } catch (e) {}

    // 3. Cache miss: fetch once with getDocs (no continuous onSnapshot listener)
    const fetchSearchSubjects = async () => {
      try {
        const q = query(collection(db, "subjects"), orderBy("name", "asc"));
        const snapshot = await getDocs(q);
        const subs = snapshot.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
        }));
        if (subs.length > 0) {
          setAllSubjects(subs);
          setCachedData('all_subjects_search', subs, CacheTTL.LONG);
          localStorage.setItem("cachedSubjects", JSON.stringify(subs));
        }
      } catch (err) {
        // In case of quota limit or error, keep whatever stale data is in storage
        const stale = getCachedData<any[]>('all_subjects_search', true);
        if (stale) setAllSubjects(stale);
      }
    };
    fetchSearchSubjects();
  }, []);

  // Handle outside click for search suggestions
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(event.target as Node)
      ) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const filteredSubjects = allSubjects
    .filter(
      (sub) =>
        sub.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (sub.description &&
          sub.description.toLowerCase().includes(searchQuery.toLowerCase())),
    )
    .sort((a, b) => {
      const aPriority = Boolean(a.isPriority);
      const bPriority = Boolean(b.isPriority);
      if (aPriority && !bPriority) return -1;
      if (!aPriority && bPriority) return 1;
      return (a.name || "").localeCompare(b.name || "", "vi");
    });

  useEffect(() => {
    if (!user || isAdmin) return;
    const permCacheKey = `user_perms_${user.uid}`;
    const cachedPerms = getCachedData<any[]>(permCacheKey, false);
    if (cachedPerms) {
      setUserPermissions(cachedPerms);
      return;
    }

    let cancelled = false;
    getDoc(doc(db, 'users', user.uid))
      .then((userSnap) => {
        if (cancelled) return;
        const perms = userSnap.exists() && Array.isArray(userSnap.data().documentPermissions)
          ? userSnap.data().documentPermissions
          : [];
        setUserPermissions(perms);
        setCachedData(permCacheKey, perms, CacheTTL.SHORT);
      })
      .catch(() => {
        const stale = getCachedData<any[]>(permCacheKey, true);
        if (!cancelled && stale) setUserPermissions(stale);
      });

    return () => {
      cancelled = true;
    };
  }, [user, isAdmin]);

  const toggleFolder = (folderDoc: any) => {
    const isOpening = !expandedFolders[folderDoc.id];
    setExpandedFolders(prev => ({ ...prev, [folderDoc.id]: isOpening }));
    if (isOpening) {
      incrementDocViewCounter();
      recordDocumentRead(folderDoc);
    }
  };

  const handleEditClick = (doc: any) => {
    setEditingDocId(doc.id);
    setUploadMode(doc.isFolder ? 'folder' : 'file');
    setFolderInputMode('manual');
    setNewDoc({
      title: doc.title,
      type: doc.type,
      url: doc.url || '',
      chapter: doc.chapter || '',
      isHidden: doc.isHidden || false
    });
    setFolderItems(doc.items && doc.items.length > 0 ? doc.items : [{ title: '', url: '' }]);
    setIsAddModalOpen(true);
  };

  const handleScanDriveFolder = async () => {
    if (!driveFolderUrl) return;
    if (!driveApiKey) {
      alert("Vui lòng nhập Google Drive API Key để sử dụng tính năng này.");
      setShowDriveApiInput(true);
      return;
    }

    let folderId = '';
    const match1 = driveFolderUrl.match(/folders\/([a-zA-Z0-9-_]+)/);
    const match2 = driveFolderUrl.match(/id=([a-zA-Z0-9-_]+)/);
    if (match1) folderId = match1[1];
    else if (match2) folderId = match2[1];
    else {
      alert("Link thư mục Google Drive không hợp lệ. Vui lòng kiểm tra lại.");
      return;
    }

    setIsScanningDrive(true);
    try {
      localStorage.setItem('driveApiKey', driveApiKey);

      const response = await fetch(`https://www.googleapis.com/drive/v3/files?q='${folderId}'+in+parents+and+trashed=false&key=${driveApiKey}&fields=files(id,name,webViewLink)&orderBy=name`);
      const data = await response.json();

      if (data.error) {
        throw new Error(data.error.message);
      }

      if (data.files && data.files.length > 0) {
        const newItems = data.files.map((file: any) => {
          const nameWithoutExt = file.name.replace(/\.[^/.]+$/, "");
          return {
            title: nameWithoutExt,
            url: file.webViewLink
          };
        });
        
        if (folderItems.length === 1 && !folderItems[0].title && !folderItems[0].url) {
          setFolderItems(newItems);
        } else {
          setFolderItems([...folderItems, ...newItems]);
        }
        
        setFolderInputMode('manual');
        setDriveFolderUrl('');
        setShowDriveApiInput(false);
      } else {
        alert("Thư mục trống hoặc không có quyền truy cập. Hãy đảm bảo thư mục đã được share 'Bất kỳ ai có liên kết'.");
      }
    } catch (error: any) {
      console.error("Error scanning drive:", error);
      alert("Lỗi khi quét thư mục: " + error.message);
      setShowDriveApiInput(true);
    } finally {
      setIsScanningDrive(false);
    }
  };

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isDataCached, setIsDataCached] = useState(false);

  // Fetch subject and documents with Cache-First strategy
  const loadSubjectAndDocs = useCallback(async (forceRefresh: boolean = false) => {
    if (!id) return;
    if (forceRefresh) setIsRefreshing(true);

    try {
      // 1. Subject info
      const cacheKeySub = `subject_${id}`;
      let cachedSub = forceRefresh ? null : getCachedData<any>(cacheKeySub);

      // Check home subjects list cache or static catalog before network call (0 reads!)
      if (!cachedSub && !forceRefresh) {
        const allSubs = getCachedData<any[]>('home_subjects_list_v2');
        const match = allSubs?.find(s => s.id === id);
        if (match) {
          cachedSub = match;
          setCachedData(cacheKeySub, match, CacheTTL.VERY_LONG);
        } else {
          try {
            const raw = localStorage.getItem('sensei_cached_subjects');
            if (raw) {
              const list = JSON.parse(raw);
              const m = list.find((s: any) => s.id === id);
              if (m) {
                cachedSub = m;
                setCachedData(cacheKeySub, m, CacheTTL.VERY_LONG);
              }
            }
          } catch (e) {}
        }
      }

      // Check static catalog for subject metadata
      if (!cachedSub) {
        const staticSubs = await getStaticSubjects(forceRefresh);
        const match = staticSubs?.find(s => s.id === id);
        if (match) {
          cachedSub = match;
          setCachedData(cacheKeySub, match, CacheTTL.VERY_LONG);
        }
      }

      if (cachedSub) {
        setSubject(cachedSub);
        document.title = `Tài liệu ${cachedSub.name} TLU`;
        setIsDataCached(true);
      } else {
        try {
          const docRef = doc(db, 'subjects', id);
          const docSnap = await getDoc(docRef);
          if (docSnap.exists()) {
            const data: any = { id: docSnap.id, ...docSnap.data() };
            setSubject(data);
            document.title = `Tài liệu ${data.name || ''} TLU`;
            setCachedData(cacheKeySub, data, CacheTTL.VERY_LONG);
          }
        } catch (subErr) {
          console.warn("[Cache] Subject fetch failed, using stale cache:", subErr);
          const staleSub = getCachedData<any>(cacheKeySub, true);
          if (staleSub) {
            setSubject(staleSub);
            document.title = `Tài liệu ${staleSub.name} TLU`;
            setIsDataCached(true);
          }
        }
      }

      // 2. Documents (Zero-Firestore-Read Mode via Static Catalog + Cache-First)
      // Regular students (and default loads) use static catalog (0 reads!)
      // When Admin explicitly refreshes (forceRefresh=true), query live Firestore so new additions show immediately!
      if (!isAdmin || !forceRefresh) {
        const staticDocs = await getStaticDocuments(id, forceRefresh);
        if (staticDocs && Array.isArray(staticDocs)) {
          setDocuments(staticDocs);
          setIsDataCached(true);
          const cacheKeyDocs = `subject_docs_${id}_${docLimit}`;
          setCachedData(cacheKeyDocs, staticDocs, CacheTTL.VERY_LONG);
          try {
            localStorage.setItem(`sensei_docs_${id}`, JSON.stringify(staticDocs));
          } catch (e) {}
          return;
        }
      }

      // If static catalog is not yet populated, check local caches
      const cacheKeyDocs = `subject_docs_${id}_${docLimit}`;
      let cachedDocs = forceRefresh ? null : getCachedData<any[]>(cacheKeyDocs);

      if (!cachedDocs && !forceRefresh) {
        try {
          const localRaw = localStorage.getItem(`sensei_docs_${id}`);
          if (localRaw) {
            const parsed = JSON.parse(localRaw);
            if (Array.isArray(parsed) && parsed.length > 0) {
              cachedDocs = parsed;
              setCachedData(cacheKeyDocs, parsed, CacheTTL.VERY_LONG);
            }
          }
        } catch (e) {}
      }

      if (cachedDocs && cachedDocs.length > 0) {
        setDocuments(cachedDocs);
        setIsDataCached(true);
      } else {
        try {
          const q = query(collection(db, 'documents'), where('subjectId', '==', id), limit(docLimit));
          const snapshot = await getDocs(q);
          const docs = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
          setDocuments(docs);
          setCachedData(cacheKeyDocs, docs, CacheTTL.VERY_LONG);
          try {
            localStorage.setItem(`sensei_docs_${id}`, JSON.stringify(docs));
          } catch (e) {}
        } catch (docErr) {
          console.warn("[Cache] Documents fetch failed, using stale cache:", docErr);
          const staleDocs = getCachedData<any[]>(cacheKeyDocs, true);
          if (staleDocs) {
            setDocuments(staleDocs);
            setIsDataCached(true);
          }
        }
      }
    } finally {
      if (forceRefresh) {
        setTimeout(() => setIsRefreshing(false), 400);
      }
    }
  }, [id, docLimit]);

  useEffect(() => {
    loadSubjectAndDocs(false);
  }, [loadSubjectAndDocs]);

  // Auto-update documents and subject when a newer catalog is deployed to Vercel CDN
  useEffect(() => {
    const handleCatalogUpdated = (e: any) => {
      const newCat = e.detail;
      if (newCat && id) {
        if (newCat.documents && newCat.documents[id]) {
          const freshDocs = newCat.documents[id];
          setDocuments(freshDocs);
          setIsDataCached(true);
        }
        if (newCat.subjects) {
          const freshSub = newCat.subjects.find((s: any) => s.id === id);
          if (freshSub) {
            setSubject(freshSub);
          }
        }
      }
    };

    window.addEventListener('sensei-catalog-updated', handleCatalogUpdated);
    return () => window.removeEventListener('sensei-catalog-updated', handleCatalogUpdated);
  }, [id]);

  // One-time Subject View Stats (for Admin) - avoids persistent onSnapshot real-time units
  useEffect(() => {
    if (!isAdmin || !id) return;
    const today = getVietnamDateString();
    let cancelled = false;

    Promise.all([
      getDoc(doc(db, 'analytics_subjects', id)),
      getDoc(doc(db, 'analytics', `sub_today_${today}_${id}`)),
    ])
      .then(([totalSnap, todaySnap]) => {
        if (cancelled) return;
        setSubjectStats({
          total: totalSnap.exists() ? totalSnap.data().views || 0 : 0,
          today: todaySnap.exists() ? todaySnap.data().visits || 0 : 0,
        });
      })
      .catch((err) => console.error(err));

    return () => {
      cancelled = true;
    };
  }, [isAdmin, id]);

  // Document View Stats (for Admin) - One-time efficient fetch
  useEffect(() => {
    if (!isAdmin || documents.length === 0) return;
    const today = getVietnamDateString();

    const fetchStats = async () => {
      try {
        const stats: Record<string, { today: number; total: number }> = {};
        await Promise.all(
          documents.map(async (d) => {
            if (!d.title && !(d.isFolder && d.id)) return;
            const docId = d.isFolder && d.id
              ? `folder_${d.id}`
              : d.title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
            if (!docId || docId === '-') return;

            try {
              const snap = await getDoc(doc(db, 'analytics_documents', docId));
              if (snap.exists()) {
                const data = snap.data();
                stats[d.id] = {
                  today: data[`daily_${today}`] || data.today || 0,
                  total: data.views || 0,
                };
              }
            } catch (e) {}
          })
        );
        setDocStatsMap(stats);
      } catch (err) {
        console.warn("Could not fetch doc stats:", err);
      }
    };

    fetchStats();
  }, [isAdmin, documents.length]);

  const handleSaveDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDoc.title.trim() || !id) return;
    
    if (uploadMode === 'file' && !newDoc.url.trim()) return;
    
    try {
      const docData: any = {
        subjectId: id,
        title: newDoc.title,
        type: newDoc.type,
        isHidden: newDoc.isHidden || false,
      };

      if (uploadMode === 'file') {
        docData.url = newDoc.url;
        docData.chapter = newDoc.chapter;
        docData.isFolder = false;
        docData.items = [];
      } else {
        docData.isFolder = true;
        docData.items = folderItems.filter(item => item.title.trim() && item.url.trim());
        docData.url = '';
        docData.chapter = newDoc.chapter;
      }

      let savedDocId = editingDocId;
      if (editingDocId) {
        await updateDoc(doc(db, 'documents', editingDocId), docData);
        if (isAdmin && user) {
          await addDoc(collection(db, 'system_updates'), {
            action: 'Cập nhật',
            entity: 'Tài liệu',
            details: `Môn: ${subject?.name || 'Không rõ'}, Tài liệu: ${newDoc.title}`,
            adminEmail: user.email,
            adminId: user.uid,
            timestamp: serverTimestamp(),
          });
        }
      } else {
        docData.createdAt = serverTimestamp();
        const docRef = await addDoc(collection(db, 'documents'), docData);
        savedDocId = docRef.id;
        if (isAdmin && user) {
          await addDoc(collection(db, 'system_updates'), {
            action: 'Tạo mới',
            entity: 'Tài liệu',
            details: `Môn: ${subject?.name || 'Không rõ'}, Tài liệu: ${newDoc.title}`,
            adminEmail: user.email,
            adminId: user.uid,
            timestamp: serverTimestamp(),
          });
        }
      }

      // Optimistic update: show on Admin screen immediately without waiting!
      const newDocItem = {
        id: savedDocId || `doc_${Date.now()}`,
        ...docData,
        createdAt: new Date().toISOString()
      };

      setDocuments((prev) => {
        if (editingDocId) {
          return prev.map((d) => (d.id === editingDocId ? { ...d, ...newDocItem } : d));
        } else {
          return [newDocItem, ...prev];
        }
      });

      // Update local caches so it persists on reload
      if (id) {
        invalidateCache(`subject_docs_${id}`);
        try {
          const localRaw = localStorage.getItem(`sensei_docs_${id}`);
          let currentList = localRaw ? JSON.parse(localRaw) : [];
          if (editingDocId) {
            currentList = currentList.map((d: any) => (d.id === editingDocId ? { ...d, ...newDocItem } : d));
          } else {
            currentList = [newDocItem, ...currentList];
          }
          localStorage.setItem(`sensei_docs_${id}`, JSON.stringify(currentList));
          setCachedData(`subject_docs_${id}_${docLimit}`, currentList, CacheTTL.VERY_LONG);
        } catch (e) {}
      }
      logFirestoreWrite(1);

      setIsAddModalOpen(false);
      setEditingDocId(null);
      setNewDoc({ title: '', type: 'Giáo trình', url: '', chapter: '', isHidden: false });
      setFolderItems([{ title: '', url: '' }]);
      setUploadMode('file');
    } catch (error) {
      console.error("Error saving document:", error);
    }
  };

  const handleDeleteDocument = async (docId: string, docTitle: string) => {
    try {
      await deleteDoc(doc(db, 'documents', docId));
      logFirestoreDelete(1);
      setDocuments((prev) => prev.filter((d) => d.id !== docId));
      if (isAdmin && user) {
        await addDoc(collection(db, 'system_updates'), {
          action: 'Xóa',
          entity: 'Tài liệu',
          details: `Môn: ${subject?.name || 'Không rõ'}, Tài liệu: ${docTitle}`,
          adminEmail: user.email,
          adminId: user.uid,
          timestamp: serverTimestamp(),
        });
      }
      if (id) {
        invalidateCache(`subject_docs_${id}`);
        try {
          const localRaw = localStorage.getItem(`sensei_docs_${id}`);
          if (localRaw) {
            const filtered = JSON.parse(localRaw).filter((d: any) => d.id !== docId);
            localStorage.setItem(`sensei_docs_${id}`, JSON.stringify(filtered));
            setCachedData(`subject_docs_${id}_${docLimit}`, filtered, CacheTTL.VERY_LONG);
          }
        } catch (e) {}
      }
      setDeleteConfirmId(null);
    } catch (error) {
      console.error("Error deleting document:", error);
    }
  };

  const handleReportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !reportDocId || !reportReason.trim()) return;
    setIsSubmittingReport(true);
    try {
      await addDoc(collection(db, 'reports'), {
        documentId: reportDocId,
        documentTitle: reportDocTitle,
        subjectId: id,
        subjectName: subject?.name || '',
        reason: reportReason.trim(),
        userId: user.uid,
        userEmail: user.email,
        status: 'pending',
        createdAt: serverTimestamp()
      });
      // Add a notification for admins
      await addDoc(collection(db, 'notifications'), {
        title: `Báo cáo tài liệu: ${reportDocTitle}`,
        message: `Lý do: ${reportReason.trim()}`,
        link: `/subject/${id}`,
        forAdminOnly: true,
        type: 'report',
        userId: user.uid,
        createdAt: serverTimestamp(),
      });
      alert('Đã gửi báo cáo thành công. Cảm ơn bạn!');
      setReportDocId(null);
      setReportReason('');
    } catch (error) {
      console.error('Error reporting:', error);
      alert('Có lỗi xảy ra khi gửi báo cáo.');
    } finally {
      setIsSubmittingReport(false);
    }
  };

  if (loading) return <div className="py-12 text-center text-slate-500">Đang tải dữ liệu...</div>;

  if (!user) {
    return (
      <div className="py-12 max-w-3xl mx-auto px-4">
        <div
          className={
            isChristmas
              ? "bg-gradient-to-br from-[#1B4332] to-[#0D2B1F] border border-[#F5C842]/40 rounded-[20px] p-8 sm:p-12 text-center shadow-xl relative overflow-visible"
              : "bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-blue-900/20 dark:to-indigo-900/20 border border-blue-200 dark:border-blue-800 rounded-2xl p-8 sm:p-12 text-center shadow-lg relative overflow-hidden"
          }
        >
          {isChristmas && <ChristmasCardSticker variant="sleigh" />}
          <div
            className={
              isChristmas
                ? "absolute top-0 left-0 w-full h-1.5 rounded-t-[20px] bg-gradient-to-r from-[#F5C842] via-[#FFD700] to-[#E74C3C]"
                : "absolute top-0 left-0 w-full h-1.5 bg-gradient-to-r from-blue-400 to-indigo-500"
            }
          />
          <div className="flex flex-col items-center gap-5 relative z-10">
            <div className="w-16 h-16 bg-white dark:bg-slate-800 rounded-full shadow-md flex items-center justify-center text-blue-600 dark:text-blue-400 mb-2 border border-slate-100 dark:border-slate-700">
              <Lock className="w-8 h-8" />
            </div>
            <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-slate-100">
              Nội dung bị khóa
            </h2>
            <p className="text-slate-600 dark:text-slate-400 max-w-lg mx-auto text-lg">
              Yêu cầu <strong>đăng nhập tài khoản Google</strong> để xem và tải các tài liệu của môn học này. Điều này giúp chúng tôi bảo vệ tài liệu được chia sẻ an toàn hơn.
            </p>
            <button
              onClick={login}
              className="mt-4 flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-8 py-3.5 rounded-xl font-bold text-lg transition-all hover:scale-105 shadow-lg shadow-blue-500/30"
            >
              <LogIn className="w-5 h-5" /> Đăng nhập ngay
            </button>
            
            <div className="mt-8 pt-6 border-t border-blue-200/50 dark:border-blue-800/50 w-full">
              <Link to="/" className="text-blue-600 dark:text-blue-400 hover:underline font-medium flex items-center justify-center gap-2">
                ← Quay lại Trang chủ
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!subject) return <div className="py-12 text-center text-slate-500">Đang tải thông tin môn học...</div>;

  // Group documents by type
  const groupedDocs = documents.reduce((acc, doc) => {
    let isCurrentlyHidden = doc.isHidden;
    
    // Check global temp unhide
    if (doc.isHidden && doc.tempUnhideUntil) {
      const unhideDate = doc.tempUnhideUntil.toDate ? doc.tempUnhideUntil.toDate() : new Date(doc.tempUnhideUntil);
      if (unhideDate.getTime() > new Date().getTime()) {
        isCurrentlyHidden = false;
      }
    }
    
    // Check specific user permission
    if (isCurrentlyHidden && !isAdmin) {
      const hasPermission = userPermissions.some(p => {
        if (p.docId !== doc.id) return false;
        if (!p.expiryTime) return true; // forever
        return p.expiryTime > new Date().getTime(); // not expired yet
      });
      
      if (!hasPermission) return acc;
    }
    
    if (!acc[doc.type]) acc[doc.type] = [];
    acc[doc.type].push(doc);
    return acc;
  }, {} as Record<string, any[]>);

  const types = ['Chatbot', 'Giáo trình', 'Slide', 'Đề cương', 'File trắc nghiệm', 'Bài tập', 'Đề thi mẫu', 'Tips', 'Công thức', 'Khác'];

  const renderDocCard = (doc: any, Icon: any, wrapperClassName?: string) => {
    const isChatbot = doc.type === 'Chatbot';
    const docStat = docStatsMap[doc.id] || { today: 0, total: 0 };

    return (
    <div
      key={doc.id}
      className={`${
        isChatbot
          ? isChristmas
            ? "relative group rounded-[20px] p-[1.5px] bg-gradient-to-r from-[#F5C842] via-[#B87333] to-[#E74C3C] shadow-[0_8px_28px_rgba(0,0,0,0.35),0_0_20px_rgba(245,200,66,0.16)] hover:shadow-[0_12px_32px_rgba(0,0,0,0.45),0_0_26px_rgba(245,200,66,0.28)] transition-all"
            : "relative group rounded-xl p-[2px] bg-gradient-to-r from-blue-500 via-indigo-500 to-purple-500 shadow-sm hover:shadow-lg transition-all"
          : isChristmas
            ? "relative bg-[#1B4332] border border-[#2D6A4F] hover:border-[#F5C842]/55 rounded-[20px] p-4 flex flex-col gap-4 shadow-[0_6px_22px_rgba(0,0,0,0.28)] hover:shadow-[0_10px_28px_rgba(0,0,0,0.36)] transition-all transform-gpu"
            : "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-col gap-4 shadow-sm hover:shadow-md transition-shadow transform-gpu"
      } ${wrapperClassName || ""}`}
    >
      {isChristmas && isChatbot && <ChristmasCardSticker variant="reindeer" size="sm" />}
      {isChristmas && !isChatbot && doc.isFolder && <ChristmasCardSticker variant="gift" size="sm" />}
      {isChristmas && !isChatbot && !doc.isFolder && <ChristmasCardSticker variant="snowflake" size="sm" />}
      <div
        className={
          isChatbot
            ? isChristmas
              ? "bg-[#1B4332] rounded-[18.5px] p-4 flex flex-col gap-4 h-full"
              : "bg-white dark:bg-slate-900 rounded-[10px] p-4 flex flex-col gap-4 h-full"
            : "contents"
        }
      >
        <div className="flex items-start gap-4">
          <div
            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
              isChatbot
                ? isChristmas
                  ? 'bg-[#0D2B1F] border border-[#F5C842]/45 text-[#F5C842]'
                  : 'bg-gradient-to-br from-indigo-100 to-purple-100 dark:from-indigo-900/30 dark:to-purple-900/30 text-indigo-600 dark:text-indigo-400'
                : isChristmas
                  ? 'bg-[#0D2B1F] border border-[#2D6A4F] text-[#F5C842]'
                  : 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400'
            }`}
          >
            <Icon className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <h4
                  className={`font-medium text-sm sm:text-base leading-snug break-words ${
                    isChatbot
                      ? isChristmas
                        ? 'text-[#F5C842] font-bold'
                        : 'text-indigo-700 dark:text-indigo-300 font-bold'
                      : 'text-slate-900 dark:text-slate-100'
                  }`}
                  title={doc.title}
                >
                  {doc.title}
                  {isChatbot && <Sparkles className="inline-block w-4 h-4 text-amber-500 ml-1.5 align-text-bottom" />}
                  {isAdmin && doc.isHidden && (
                    <span className="inline-block ml-2 align-middle">
                      {(() => {
                        let unhideDate = null;
                        if (doc.tempUnhideUntil) {
                          unhideDate = doc.tempUnhideUntil.toDate ? doc.tempUnhideUntil.toDate() : new Date(doc.tempUnhideUntil);
                        }
                        if (unhideDate && unhideDate.getTime() > new Date().getTime()) {
                          return <span className="bg-blue-200 dark:bg-blue-700 text-blue-800 dark:text-blue-100 px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider whitespace-nowrap">Hiện tạm thời</span>;
                        }
                        return <span className="bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider whitespace-nowrap">Đang ẩn</span>;
                      })()}
                    </span>
                  )}
                </h4>
                {doc.chapter && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 truncate">
                    {doc.chapter}
                  </p>
                )}
              </div>
              {doc.isFolder && (
                <button 
                  onClick={() => toggleFolder(doc)}
                  className={`flex items-center gap-1.5 px-3.5 py-1.5 text-xs sm:text-sm font-bold transition-all shrink-0 shadow-sm active:scale-95 cursor-pointer ${
                    isChristmas
                      ? expandedFolders[doc.id]
                        ? 'rounded-full text-[#F5C842] bg-[#0D2B1F] hover:bg-[#2D6A4F]/60 border border-[#F5C842]/45'
                        : 'rounded-full text-[#07160E] bg-[#F5C842] hover:bg-[#FFD700] shadow-[0_0_18px_rgba(245,200,66,0.32)]'
                      : expandedFolders[doc.id]
                        ? 'rounded-lg text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/70 hover:bg-blue-100 dark:hover:bg-blue-900/60 border border-blue-200 dark:border-blue-800/80'
                        : 'rounded-lg text-white bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-600 hover:from-blue-700 hover:via-indigo-700 hover:to-blue-700 shadow-blue-500/20'
                  }`}
                >
                  {expandedFolders[doc.id] ? (
                    <><ChevronUp className="w-4 h-4" /> Thu gọn</>
                  ) : (
                    <><ChevronDown className="w-4 h-4" /> Mở rộng</>
                  )}
                </button>
              )}
            </div>
            
            <div className="flex flex-wrap items-center justify-between gap-3 mt-3">
              <div className="flex flex-wrap items-center gap-2">
                {!doc.isFolder ? (
                  <a
                    href={doc.url}
                    onClick={isChatbot ? undefined : (e) => handleDocumentClick(e, doc.title, doc.url, doc)}
                    target={isChatbot ? "_blank" : undefined}
                    rel={isChatbot ? "noopener noreferrer" : undefined}
                    className={`inline-flex items-center gap-1.5 px-4 py-1.5 text-sm transition-all shadow-sm ${
                      isChristmas
                        ? isChatbot
                          ? 'rounded-full font-bold bg-gradient-to-r from-[#C0392B] to-[#E74C3C] hover:from-[#D64536] hover:to-[#C0392B] text-[#F0EDE8] border border-[#F5C842]/55 shadow-[0_0_18px_rgba(231,76,60,0.35)]'
                          : 'rounded-full font-bold bg-[#F5C842] hover:bg-[#FFD700] text-[#07160E] shadow-[0_0_16px_rgba(245,200,66,0.28)]'
                        : isChatbot
                          ? 'rounded-lg font-medium text-white bg-gradient-to-r from-indigo-500 to-purple-600 hover:from-indigo-600 hover:to-purple-700'
                          : 'rounded-lg font-medium text-white bg-blue-600 hover:bg-blue-700'
                    }`}
                  >
                    {isChatbot ? <><Bot className="w-4 h-4" /> Mở Chatbot</> : <><ExternalLink className="w-4 h-4" /> Xem tài liệu</>}
                  </a>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 rounded-lg">
                    <Folder className="w-4 h-4" /> {doc.items?.length || 0} mục
                  </span>
                )}

                {/* Admin Document Views Stat Pill */}
                {isAdmin && (
                  <span 
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-50/70 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border border-blue-200/60 dark:border-blue-900/50 text-xs font-medium" 
                    title="Thống kê lượt xem tài liệu này (Dành riêng cho Admin)"
                  >
                    <Eye className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                    <span>Hôm nay: <strong className="font-bold text-blue-600 dark:text-blue-400">{docStat.today}</strong></span>
                    <span className="text-slate-300 dark:text-slate-600">•</span>
                    <span>Tổng: <strong className="font-bold text-slate-800 dark:text-slate-200">{docStat.total}</strong></span>
                  </span>
                )}
              </div>
              
              <div className="flex items-center gap-3">
                {user && (
                  <button
                    onClick={() => { setReportDocId(doc.id); setReportDocTitle(doc.title); }}
                    className="text-red-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30 p-1.5 rounded-full transition-colors"
                    title="Báo cáo lỗi tài liệu"
                  >
                    <Flag className="w-4 h-4" />
                  </button>
                )}
                 
                {isAdmin && (
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => handleEditClick(doc)}
                      className="text-xs font-medium text-blue-500 hover:text-blue-600 flex items-center gap-1"
                    >
                      <Edit2 className="w-3 h-3" /> Sửa
                    </button>
                    <button
                      onClick={() => setDeleteConfirmId(doc.id)}
                      className="text-xs font-medium text-red-500 hover:text-red-600 flex items-center gap-1"
                    >
                      <Trash2 className="w-3 h-3" /> Xóa
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Expanded Folder Items */}
        {doc.isFolder && expandedFolders[doc.id] && doc.items && doc.items.length > 0 && (
          <div className="pl-0 sm:pl-14 pt-3 mt-1 border-t border-slate-100 dark:border-slate-800/60">
            <div className="flex flex-col gap-1.5">
              {doc.items.map((item: any, idx: number) => (
                <a 
                  key={idx}
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => handleDocumentClick(e, item.title, item.url, doc)}
                  className={
                    isChristmas
                      ? "group flex items-center justify-between p-2.5 sm:p-3 rounded-xl bg-[#0D2B1F]/90 hover:bg-[#143929] border border-[#2D6A4F]/80 hover:border-[#F5C842]/60 hover:shadow-sm transition-all"
                      : "group flex items-center justify-between p-2.5 sm:p-3 rounded-xl bg-slate-50 hover:bg-white dark:bg-slate-800/30 dark:hover:bg-slate-800 border border-slate-200/50 dark:border-slate-700/30 hover:border-blue-200 dark:hover:border-blue-800 hover:shadow-sm transition-all"
                  }
                  title={item.title}
                >
                  <div className="flex items-center gap-3 min-w-0 pr-2">
                    <div
                      className={
                        isChristmas
                          ? "w-8 h-8 rounded-lg bg-[#1B4332] border border-[#2D6A4F] text-[#F5C842] flex items-center justify-center shrink-0 transition-colors"
                          : "w-8 h-8 rounded-lg bg-blue-100/50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0 group-hover:bg-blue-100 dark:group-hover:bg-blue-900/40 transition-colors"
                      }
                    >
                      <FileText className="w-4 h-4" />
                    </div>
                    <span
                      className={
                        isChristmas
                          ? "text-sm font-medium text-[#F0EDE8] truncate group-hover:text-[#F5C842] transition-colors"
                          : "text-sm font-medium text-slate-700 dark:text-slate-300 truncate group-hover:text-blue-700 dark:group-hover:text-blue-400 transition-colors"
                      }
                    >
                      {item.title}
                    </span>
                  </div>
                  <div
                    className={
                      isChristmas
                        ? "flex items-center gap-1 px-3 py-1 rounded-full text-xs font-bold text-[#F5C842] bg-[#1B4332] border border-[#F5C842]/40 group-hover:bg-[#F5C842] group-hover:text-[#07160E] group-hover:border-[#FFD700] transition-all shrink-0 shadow-2xs"
                        : "flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/60 border border-blue-200/60 dark:border-blue-800/50 group-hover:bg-blue-600 group-hover:text-white group-hover:border-blue-600 transition-all shrink-0 shadow-2xs"
                    }
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Xem</span>
                  </div>
                </a>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
    );
  };

  return (
    <div className="w-full max-w-[1760px] mx-auto px-1 sm:px-3 lg:px-4 flex justify-between gap-3 xl:gap-6 2xl:gap-8 relative">
      {/* Banner dọc bên trái - cố định sát lề */}
      <SideBannerColumn side="left" className="hidden xl:block w-36 2xl:w-48" stickyTop="top-20" minWidthQuery="(min-width: 1280px)" />

      {/* Nội dung chính của môn học */}
      <div className="flex-1 max-w-5xl mx-auto min-w-0 space-y-6 sm:space-y-8">
        {/* Header */}
      <div className="text-center space-y-2 sm:space-y-3 py-3 sm:py-6 relative">
        <div className="flex flex-col items-center justify-center gap-2">
          {isChristmas && (
            <div className="inline-flex items-center gap-2 sleigh-glide mb-0.5" aria-hidden="true">
              <SantaSleighSvg className="w-24 h-10 drop-shadow-md" />
            </div>
          )}
          <h1 className="text-3xl md:text-4xl font-bold flex items-center justify-center gap-3">
            <Book className="w-8 h-8 text-blue-500" /> {subject.name}
          </h1>

          {/* Admin Real-time View Stats Badge */}
          {isAdmin && (
            <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-blue-50/90 dark:bg-blue-950/40 border border-blue-200/80 dark:border-blue-800/60 shadow-xs text-xs">
              <span className="flex items-center gap-1 font-semibold text-blue-600 dark:text-blue-400">
                <Eye className="w-3.5 h-3.5" /> Lượt truy cập:
              </span>
              <span className="text-slate-700 dark:text-slate-300">
                Hôm nay: <strong className="text-blue-600 dark:text-blue-400 font-bold">{subjectStats.today}</strong>
              </span>
              <span className="text-slate-300 dark:text-slate-700">•</span>
              <span className="text-slate-700 dark:text-slate-300">
                Tổng: <strong className="font-bold text-slate-900 dark:text-slate-100">{subjectStats.total}</strong>
              </span>
            </div>
          )}
        </div>

        <p className="text-slate-500 dark:text-slate-400 max-w-2xl mx-auto text-sm sm:text-base">
          {subject.description || `Tổng hợp tài liệu môn ${subject.name} - Sinh viên TLU`}
        </p>

        {/* Thin Search Bar */}
        <div className="max-w-md mx-auto mt-4 sm:mt-6 relative z-30 text-left" ref={searchContainerRef}>
          <div className="relative">
            {isChristmas && (
              <>
                <span className="pointer-events-none select-none absolute -top-3.5 -right-2 z-20 rotate-[14deg]" aria-hidden="true">
                  <SantaHatSvg className="w-8 h-8 drop-shadow-md" />
                </span>
                <span className="pointer-events-none select-none absolute -top-1 left-6 right-10 z-10 opacity-75" aria-hidden="true">
                  <ChristmasSnowCap className="w-full h-2.5" />
                </span>
              </>
            )}
            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
              <Search className="h-4 w-4 text-slate-400" />
            </div>
            <input
              type="text"
              className="block w-full pl-10 pr-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-full shadow-sm focus:shadow-md focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all outline-none text-sm"
              placeholder="Tìm kiếm môn học khác..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setShowSuggestions(true);
              }}
              onFocus={() => setShowSuggestions(true)}
            />
          </div>
          
          {showSuggestions && searchQuery && (
            <div className="absolute w-full mt-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg z-50 overflow-hidden max-h-60 overflow-y-auto hidden-scrollbar">
              {filteredSubjects.length > 0 ? (
                filteredSubjects.map((sub) => (
                  <button
                    key={`suggestion-${sub.id}`}
                    onClick={() => {
                      setSearchQuery("");
                      setShowSuggestions(false);
                      navigate(`/subject/${sub.id}`);
                    }}
                    className="w-full text-left px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800 border-b border-slate-100 dark:border-slate-800 last:border-0 transition-colors flex items-center gap-3"
                  >
                    <Search className="w-4 h-4 text-slate-400 shrink-0" />
                    <span className="text-sm truncate">{sub.name}</span>
                    {sub.isPriority && (
                      <span className="ml-auto inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-200 dark:border-amber-800/40 shrink-0">
                        <Pin className="w-2.5 h-2.5 rotate-45" /> Ưu tiên
                      </span>
                    )}
                  </button>
                ))
              ) : (
                <div className="px-4 py-3 text-slate-500 text-sm">
                  Không tìm thấy "{searchQuery}"
                </div>
              )}
            </div>
          )}
        </div>

        {/* Mobile Horizontal Sponsor Banner */}
        <MobileHorizontalBanner className="max-w-md mx-auto mt-3" />
      </div>

      {/* Action Bar */}
      <div className="flex flex-col sm:flex-row gap-4 items-center justify-between">
        <div className="flex items-center gap-3">
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-2">
            <div className="w-2 h-4 bg-blue-500 rounded-sm"></div>
            Tài liệu môn học
          </h2>
          <button
            onClick={() => loadSubjectAndDocs(true)}
            disabled={isRefreshing}
            className="flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 rounded-lg transition-all active:scale-95 disabled:opacity-60"
            title="Làm mới để lấy tài liệu mới nhất từ máy chủ"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-blue-500' : ''}`} />
            <span>{isRefreshing ? 'Đang cập nhật...' : 'Làm mới'}</span>
          </button>
        </div>
        {isAdmin && (
          <button
            onClick={() => {
              setEditingDocId(null);
              setNewDoc({ title: '', type: 'Giáo trình', url: '', chapter: '', isHidden: false });
              setFolderItems([{ title: '', url: '' }]);
              setUploadMode('file');
              setIsAddModalOpen(true);
            }}
            className="flex items-center gap-2 text-sm bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400 px-4 py-2 rounded-lg hover:bg-blue-200 dark:hover:bg-blue-900/50 transition-colors"
          >
            <Plus className="w-4 h-4" /> Thêm tài liệu
          </button>
        )}
      </div>


      {/* Document Categories */}
      <div className="space-y-8">
        {types.map(type => {
          const docs = groupedDocs[type];
          if (!docs || docs.length === 0) return null;
          const Icon = typeIcons[type] || Folder;

          return (
            <div key={type} className="space-y-4">
              <h3 className="text-lg font-bold flex items-center gap-2">
                <Icon className="w-5 h-5 text-blue-500" /> {type}
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                {docs.map((doc, index) => {
                   const isLastAndOdd = docs.length % 2 !== 0 && index === docs.length - 1;
                   return renderDocCard(doc, Icon, isLastAndOdd ? "md:col-span-2" : "");
                })}
              </div>
            </div>
          );
        })}
        
        {documents.length > 0 && documents.length >= docLimit && (
          <div className="flex justify-center pt-4">
            <button
              onClick={() => setDocLimit(prev => prev + 50)}
              className="px-6 py-2.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl transition-colors font-medium text-sm border border-slate-200 dark:border-slate-700"
            >
              Tải thêm tài liệu
            </button>
          </div>
        )}

        {documents.length === 0 && (
          <div className="text-center py-12 text-slate-500 dark:text-slate-400 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800">
            Chưa có tài liệu nào cho môn học này.
          </div>
        )}
      </div>

      {/* Add/Edit Document Modal */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-xs">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-xl shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col max-h-[92vh] sm:max-h-[88vh] overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            
            {/* Modal Header */}
            <div className="px-5 sm:px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                  {uploadMode === 'folder' ? <Folder className="w-4 h-4" /> : <FileText className="w-4 h-4" />}
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                    {editingDocId ? 'Sửa tài liệu' : 'Thêm tài liệu mới'}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {uploadMode === 'folder' ? 'Thư mục tài liệu với nhiều mục/chương' : 'Tài liệu dạng tệp tin đơn lẻ'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAddModalOpen(false)}
                className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors"
                title="Đóng"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Mode Switcher Tabs */}
            <div className="px-5 sm:px-6 pt-3 pb-2 shrink-0 bg-slate-50/50 dark:bg-slate-800/20 border-b border-slate-100 dark:border-slate-800/60">
              <div className="flex gap-2 p-1 bg-slate-200/70 dark:bg-slate-800 rounded-xl">
                <button
                  type="button"
                  onClick={() => setUploadMode('file')}
                  className={`flex-1 py-1.5 sm:py-2 text-xs sm:text-sm font-semibold rounded-lg transition-all flex items-center justify-center gap-1.5 ${
                    uploadMode === 'file'
                      ? 'bg-white dark:bg-slate-700 shadow-sm text-blue-600 dark:text-blue-400'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>1 File</span>
                </button>
                <button
                  type="button"
                  onClick={() => setUploadMode('folder')}
                  className={`flex-1 py-1.5 sm:py-2 text-xs sm:text-sm font-semibold rounded-lg transition-all flex items-center justify-center gap-1.5 ${
                    uploadMode === 'folder'
                      ? 'bg-white dark:bg-slate-700 shadow-sm text-blue-600 dark:text-blue-400'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <Folder className="w-3.5 h-3.5" />
                  <span>Folder (Nhiều mục)</span>
                  {uploadMode === 'folder' && folderItems.length > 0 && folderItems[0].title && (
                    <span className="ml-1 px-1.5 py-0.2 bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300 rounded-full text-[10px]">
                      {folderItems.length}
                    </span>
                  )}
                </button>
              </div>
            </div>

            {/* Form with Scrollable Content & Sticky Footer */}
            <form onSubmit={handleSaveDocument} className="flex-1 min-h-0 flex flex-col overflow-hidden">
              {/* Scrollable Body */}
              <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-4">
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                    Tên tài liệu {uploadMode === 'folder' && '(Tên thư mục)'} <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder={uploadMode === 'folder' ? 'VD: Trọn bộ Giáo trình & Slide bài giảng' : 'VD: Giáo trình Nguyên lý thống kê'}
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-200 dark:border-slate-700 rounded-xl bg-slate-50/50 dark:bg-slate-800/50 focus:bg-white dark:focus:bg-slate-900 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none transition-all"
                    value={newDoc.title}
                    onChange={e => setNewDoc({...newDoc, title: e.target.value})}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                    Loại tài liệu
                  </label>
                  <select
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-200 dark:border-slate-700 rounded-xl bg-slate-50/50 dark:bg-slate-800/50 focus:bg-white dark:focus:bg-slate-900 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none transition-all"
                    value={newDoc.type}
                    onChange={e => setNewDoc({...newDoc, type: e.target.value})}
                  >
                    {types.map(t => (
                      <option key={t} value={t} className="text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-900">{t}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                    Chương / Ghi chú (Tùy chọn)
                  </label>
                  <input
                    type="text"
                    placeholder="VD: Chương 1, (Without Answers), Bộ 5 đề..."
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-200 dark:border-slate-700 rounded-xl bg-slate-50/50 dark:bg-slate-800/50 focus:bg-white dark:focus:bg-slate-900 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none transition-all"
                    value={newDoc.chapter}
                    onChange={e => setNewDoc({...newDoc, chapter: e.target.value})}
                  />
                </div>

                {uploadMode === 'file' ? (
                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                      URL tài liệu (Link Drive / PDF) <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="url"
                      required
                      placeholder="https://drive.google.com/..."
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-200 dark:border-slate-700 rounded-xl bg-slate-50/50 dark:bg-slate-800/50 focus:bg-white dark:focus:bg-slate-900 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none transition-all"
                      value={newDoc.url}
                      onChange={e => setNewDoc({...newDoc, url: e.target.value})}
                    />
                  </div>
                ) : (
                  <div className="space-y-3 pt-1">
                    {/* Sub tabs: Manual vs Drive scan */}
                    <div className="flex gap-4 border-b border-slate-200 dark:border-slate-700">
                      <button
                        type="button"
                        onClick={() => setFolderInputMode('manual')}
                        className={`text-sm font-semibold pb-2.5 -mb-[1px] border-b-2 transition-colors flex items-center gap-1.5 ${
                          folderInputMode === 'manual'
                            ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                            : 'border-transparent text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
                        }`}
                      >
                        <span>Nhập thủ công</span>
                        <span className="text-xs px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                          {folderItems.length}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setFolderInputMode('auto')}
                        className={`text-sm font-semibold pb-2.5 -mb-[1px] border-b-2 transition-colors flex items-center gap-1.5 ${
                          folderInputMode === 'auto'
                            ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                            : 'border-transparent text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
                        }`}
                      >
                        <Zap className="w-3.5 h-3.5 text-amber-500" />
                        <span>Quét từ link Drive</span>
                      </button>
                    </div>

                    {folderInputMode === 'auto' ? (
                      <div className="space-y-3.5 bg-blue-50/70 dark:bg-blue-950/20 p-4 rounded-xl border border-blue-100 dark:border-blue-900/30">
                        <div className="flex items-start gap-2.5 text-xs text-blue-800 dark:text-blue-300 leading-relaxed">
                          <Zap className="w-4 h-4 text-amber-500 mt-0.5 shrink-0" />
                          <p>
                            Dán đường link thư mục Google Drive (đã bật quyền <strong>"Bất kỳ ai có liên kết"</strong>). 
                            Hệ thống sẽ tự động quét và thêm tất cả tài liệu vào danh sách bên dưới.
                          </p>
                        </div>
                        
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                            Link thư mục Google Drive
                          </label>
                          <input
                            type="url"
                            placeholder="https://drive.google.com/drive/folders/..."
                            className="w-full px-3 py-2 text-sm border border-slate-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none"
                            value={driveFolderUrl}
                            onChange={e => setDriveFolderUrl(e.target.value)}
                          />
                        </div>

                        {showDriveApiInput && (
                          <div>
                            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1 flex justify-between items-center">
                              <span>Google Drive API Key</span>
                              <a
                                href="https://developers.google.com/drive/api/quickstart/js"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-blue-500 hover:underline text-[11px]"
                              >
                                Cách lấy Key?
                              </a>
                            </label>
                            <input
                              type="text"
                              placeholder="AIzaSy..."
                              className="w-full px-3 py-2 text-sm border border-slate-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none"
                              value={driveApiKey}
                              onChange={e => setDriveApiKey(e.target.value)}
                            />
                          </div>
                        )}

                        <button
                          type="button"
                          onClick={handleScanDriveFolder}
                          disabled={isScanningDrive || !driveFolderUrl}
                          className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 disabled:bg-blue-400 text-white rounded-lg transition-colors font-semibold text-sm flex items-center justify-center gap-2 shadow-sm"
                        >
                          {isScanningDrive ? (
                            <>
                              <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                              <span>Đang quét tệp từ Drive...</span>
                            </>
                          ) : (
                            <>
                              <Zap className="w-4 h-4" />
                              <span>Quét thư mục & Thêm tự động</span>
                            </>
                          )}
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between">
                          <label className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                            Các mục trong thư mục ({folderItems.length})
                          </label>
                          <div className="flex items-center gap-2">
                            {folderItems.length > 3 && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (window.confirm("Bạn có chắc chắn muốn xóa hết tất cả các mục?")) {
                                    setFolderItems([{ title: '', url: '' }]);
                                  }
                                }}
                                className="text-xs text-red-500 hover:text-red-600 dark:hover:text-red-400 hover:underline"
                              >
                                Xóa tất cả
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setFolderItems([...folderItems, { title: '', url: '' }])}
                              className="text-xs text-blue-600 dark:text-blue-400 font-semibold flex items-center gap-1 hover:underline bg-blue-50 dark:bg-blue-900/30 px-2 py-1 rounded-md"
                            >
                              <Plus className="w-3.5 h-3.5" /> Thêm mục
                            </button>
                          </div>
                        </div>

                        {/* List of items */}
                        <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                          {folderItems.map((item, index) => (
                            <div
                              key={index}
                              className="group p-2.5 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-200/80 dark:border-slate-700/60 flex items-start gap-2.5 transition-all hover:border-blue-300 dark:hover:border-blue-700"
                            >
                              <div className="w-6 h-6 rounded-md bg-white dark:bg-slate-700 text-slate-500 dark:text-slate-300 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5 border border-slate-200 dark:border-slate-600">
                                {index + 1}
                              </div>
                              <div className="flex-1 space-y-1.5 min-w-0">
                                <input
                                  type="text"
                                  placeholder="Tên mục (VD: Chương 1 - Nhập môn)"
                                  required
                                  className="w-full px-2.5 py-1.5 text-xs sm:text-sm border border-slate-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 focus:ring-1 focus:ring-blue-500 focus:border-blue-500 outline-none"
                                  value={item.title}
                                  onChange={e => {
                                    const newItems = [...folderItems];
                                    newItems[index].title = e.target.value;
                                    setFolderItems(newItems);
                                  }}
                                />
                                <input
                                  type="url"
                                  placeholder="Link xem tài liệu (Drive/PDF)..."
                                  required
                                  className="w-full px-2.5 py-1.5 text-xs sm:text-sm border border-slate-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 focus:ring-1 focus:ring-blue-500 focus:border-blue-500 outline-none"
                                  value={item.url}
                                  onChange={e => {
                                    const newItems = [...folderItems];
                                    newItems[index].url = e.target.value;
                                    setFolderItems(newItems);
                                  }}
                                />
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  if (folderItems.length > 1) {
                                    setFolderItems(folderItems.filter((_, i) => i !== index));
                                  }
                                }}
                                className="p-1.5 text-slate-400 hover:text-red-500 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg transition-colors mt-0.5 shrink-0"
                                disabled={folderItems.length === 1}
                                title="Xóa mục này"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          ))}
                        </div>

                        <button
                          type="button"
                          onClick={() => setFolderItems([...folderItems, { title: '', url: '' }])}
                          className="w-full py-2 border border-dashed border-slate-300 dark:border-slate-700 hover:border-blue-500 dark:hover:border-blue-400 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors flex items-center justify-center gap-1.5"
                        >
                          <Plus className="w-3.5 h-3.5" /> Thêm mục tiếp theo
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Visibility Checkbox */}
                <div className="pt-2">
                  <label htmlFor="isHidden" className="flex items-center gap-2.5 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-700/50 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      id="isHidden"
                      checked={newDoc.isHidden}
                      onChange={e => setNewDoc({...newDoc, isHidden: e.target.checked})}
                      className="w-4 h-4 text-blue-600 border-slate-300 rounded focus:ring-blue-500 cursor-pointer"
                    />
                    <div className="text-xs">
                      <span className="font-semibold text-slate-800 dark:text-slate-200 block">Ẩn tài liệu này</span>
                      <span className="text-slate-500 dark:text-slate-400">Chỉ có Quản trị viên (Admin) mới nhìn thấy và tải tài liệu này.</span>
                    </div>
                  </label>
                </div>
              </div>

              {/* Sticky Footer */}
              <div className="px-5 sm:px-6 py-3.5 bg-slate-50 dark:bg-slate-800/70 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
                <div className="text-xs text-slate-500 dark:text-slate-400 hidden sm:block">
                  {uploadMode === 'folder' ? (
                    <span>
                      <strong>{folderItems.filter(i => i.title.trim() && i.url.trim()).length}</strong> / {folderItems.length} mục hoàn thiện
                    </span>
                  ) : (
                    <span>Tài liệu đơn lẻ</span>
                  )}
                </div>
                <div className="flex items-center gap-2.5 w-full sm:w-auto justify-end">
                  <button
                    type="button"
                    onClick={() => setIsAddModalOpen(false)}
                    className="flex-1 sm:flex-initial px-4 py-2 text-sm font-medium border border-slate-200 dark:border-slate-700 rounded-xl hover:bg-white dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 transition-colors"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    className="flex-1 sm:flex-initial px-5 py-2 text-sm font-semibold bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white rounded-xl shadow-sm transition-all"
                  >
                    {editingDocId ? 'Lưu thay đổi' : 'Thêm tài liệu'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Report Modal */}
      {reportDocId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 dark:bg-black/70">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-sm p-6 shadow-xl border border-slate-200 dark:border-slate-800 text-center relative overflow-hidden">
            <div className="w-16 h-16 bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400 rounded-full flex items-center justify-center mx-auto mb-4">
               <Flag className="w-8 h-8" />
            </div>
            <h3 className="text-xl font-bold mb-2">Báo cáo lỗi</h3>
            <p className="text-sm text-slate-500 dark:text-slate-400 mb-4 line-clamp-2">
              Bạn đang báo cáo tài liệu: <span className="font-semibold">{reportDocTitle}</span>
            </p>
            <form onSubmit={handleReportSubmit}>
              <textarea
                value={reportReason}
                onChange={(e) => setReportReason(e.target.value)}
                placeholder="Nhập chi tiết nội dung lỗi..."
                className="w-full px-4 py-3 border border-slate-200 dark:border-slate-700 rounded-xl bg-slate-50 dark:bg-slate-800/50 focus:ring-2 focus:ring-blue-500 outline-none resize-none text-sm mb-4"
                rows={4}
                required
              />
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => { setReportDocId(null); setReportReason(''); }}
                  className="flex-1 px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors font-medium text-slate-600 dark:text-slate-300"
                  disabled={isSubmittingReport}
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="flex-1 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl transition-colors font-medium disabled:opacity-50"
                  disabled={isSubmittingReport || !reportReason.trim()}
                >
                  {isSubmittingReport ? 'Đang gửi...' : 'Gửi báo cáo'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteConfirmId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-sm p-6 shadow-xl border border-slate-200 dark:border-slate-800 text-center">
            <div className="w-16 h-16 bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400 rounded-full flex items-center justify-center mx-auto mb-4">
              <Trash2 className="w-8 h-8" />
            </div>
            <h3 className="text-xl font-bold mb-2">Xóa tài liệu?</h3>
            <p className="text-slate-500 dark:text-slate-400 mb-6">Bạn có chắc chắn muốn xóa tài liệu này? Hành động này không thể hoàn tác.</p>
            <div className="flex gap-3">
              <button
                onClick={() => setDeleteConfirmId(null)}
                className="flex-1 px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors font-medium"
              >
                Hủy
              </button>
              <button
                onClick={() => {
                  const docToDelete = documents.find(d => d.id === deleteConfirmId);
                  if (docToDelete) handleDeleteDocument(deleteConfirmId, docToDelete.title);
                }}
                className="flex-1 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl transition-colors font-medium"
              >
                Xóa
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Choice Modal for Document Opening Options */}
      {showChoiceModal && selectedDocument && (
        <div className="fixed inset-0 z-[55] flex items-center justify-center p-4 bg-black/70">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-md p-8 shadow-2xl border border-slate-200 dark:border-slate-800 text-center relative overflow-hidden">
            <div className="w-16 h-16 bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 rounded-2xl flex items-center justify-center mx-auto mb-4">
              <LayoutTemplate className="w-8 h-8" />
            </div>
            <h3 className="text-2xl font-bold mb-2">Mở tài liệu</h3>
            <p className="text-slate-500 dark:text-slate-400 mb-8 max-w-sm mx-auto">
              Bạn muốn mở <strong>{selectedDocument.title}</strong> ở đâu?
            </p>

            <div className="flex flex-col gap-4">
              <button 
                onClick={() => {
                  setShowChoiceModal(false);
                  setShowIframeModal(true);
                }}
                className="flex items-center justify-center gap-2 w-full py-3.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-medium transition-colors shadow-md shadow-blue-500/20"
              >
                Xem ngay tại SenseiTLU
              </button>
              
              <a
                href={selectedDocument.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setShowChoiceModal(false)}
                className="flex items-center justify-center gap-2 w-full py-3.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-xl font-medium transition-colors border border-slate-200 dark:border-slate-700"
              >
                Xem trực tiếp <ExternalLink className="w-4 h-4 ml-1" />
              </a>
            </div>
            <button 
              onClick={() => setShowChoiceModal(false)} 
              className="mt-6 text-sm font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-300 transition-colors"
            >
              Hủy
            </button>
          </div>
        </div>
      )}

      {/* Embedded Document View Modal */}
      {showIframeModal && selectedDocument && (
        <div className="fixed inset-0 z-[60] p-0 sm:p-6 md:p-8 flex items-center justify-center bg-black/80">
          <div className="w-full h-full sm:h-[85vh] max-w-6xl bg-white dark:bg-slate-900 sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden border-0 sm:border border-slate-200 dark:border-slate-800">
            <div className="h-14 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 flex items-center justify-between px-2 sm:px-6 shrink-0">
              <div className="flex items-center gap-2 sm:gap-3 w-3/4">
                <div className="w-7 h-7 sm:w-8 sm:h-8 shrink-0 bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center rounded-lg shadow-sm">
                  <Book className="w-4 h-4" />
                </div>
                <h2 className="font-bold text-sm sm:text-base text-slate-800 dark:text-slate-200 truncate pr-2 sm:pr-4">{selectedDocument.title}</h2>
              </div>
              <div className="flex items-center gap-1 sm:gap-2 shrink-0">
                <a 
                  href={selectedDocument.url} 
                  target="_blank" 
                  rel="noopener noreferrer" 
                  className="p-2 text-slate-500 hover:text-blue-600 hover:bg-blue-100 dark:hover:bg-blue-900/30 rounded-lg transition-colors" 
                  title="Mở trong Google Drive"
                >
                  <ExternalLink className="w-5 h-5" />
                </a>
                <div className="w-px h-5 bg-slate-300 dark:bg-slate-700 mx-1"></div>
                <button 
                  onClick={() => setShowIframeModal(false)} 
                  className="p-2 text-slate-500 hover:text-red-600 hover:bg-red-100 dark:hover:bg-red-900/30 rounded-lg transition-colors" 
                  title="Đóng (Esc)"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="flex-1 w-full bg-slate-100 dark:bg-slate-900/50">
              {/* Embedded Iframe */}
              <iframe 
                src={getEmbedUrl(selectedDocument.url)} 
                className="w-full h-full border-0" 
                allow="autoplay; fullscreen"
                title="Trình xem tài liệu"
              />
            </div>
          </div>
        </div>
      )}
      </div>

      {/* Banner dọc bên phải - cố định sát lề */}
      <SideBannerColumn side="right" className="hidden xl:block w-36 2xl:w-48" stickyTop="top-20" minWidthQuery="(min-width: 1280px)" />
    </div>
  );
}
