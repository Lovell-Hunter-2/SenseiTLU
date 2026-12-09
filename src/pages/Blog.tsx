import React, { useState, useEffect } from 'react';
import { collection, onSnapshot, addDoc, serverTimestamp, query, orderBy, deleteDoc, doc, setDoc, updateDoc, limit } from 'firebase/firestore';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { Plus, Trash2, Edit2, Calendar, Image as ImageIcon, ShieldCheck, User as UserIcon, ToggleLeft, ToggleRight, X } from 'lucide-react';
import BlogInteractions from '../components/BlogInteractions';

const isImageUrl = (url: string) => {
  return /\.(jpeg|jpg|gif|png|webp|svg)(\?.*)?$/i.test(url) || url.includes('drive.google.com/uc') || url.includes('images');
};

export default function Blog() {
  const [posts, setPosts] = useState<any[]>([]);
  const [postLimit, setPostLimit] = useState(10);
  const [allowPublicPosting, setAllowPublicPosting] = useState(false);
  const { user, isAdmin } = useAuth();
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [newPost, setNewPost] = useState({ title: '', content: '', imageUrl: '' });
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [editingPost, setEditingPost] = useState<any>(null);

  useEffect(() => {
    document.title = "Blog | SenseiTLU";
    const q = query(collection(db, 'blog'), orderBy('createdAt', 'desc'), limit(postLimit));
    const unsubscribePosts = onSnapshot(q, (snapshot) => {
      const fetchedPosts = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setPosts(fetchedPosts);
    });

    const unsubscribeSettings = onSnapshot(doc(db, 'settings', 'blog'), (docSnap) => {
      if (docSnap.exists()) {
        setAllowPublicPosting(docSnap.data().allowPublicPosting || false);
      }
    });

    return () => {
      unsubscribePosts();
      unsubscribeSettings();
    };
  }, []);

  useEffect(() => {
    if (posts.length > 0 && window.location.hash) {
      const id = window.location.hash.substring(1); // remove '#'
      const element = document.getElementById(id);
      if (element) {
        setTimeout(() => element.scrollIntoView({ behavior: 'smooth' }), 500);
      }
    }
  }, [posts]);

  const togglePublicPosting = async () => {
    if (!isAdmin) return;
    try {
      await setDoc(doc(db, 'settings', 'blog'), { allowPublicPosting: !allowPublicPosting }, { merge: true });
    } catch (error) {
      console.error("Error toggling public posting:", error);
    }
  };

  const handleAddPost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPost.title.trim() || !user) return;
    
    // Check cooldown
    const lastPostTime = localStorage.getItem('last_post_time');
    if (lastPostTime && Date.now() - parseInt(lastPostTime) < 20000) {
      alert('Hệ thống đang xử lý. Vui lòng đợi 20 giây trước khi đăng bài mới để tránh spam!');
      return;
    }
    localStorage.setItem('last_post_time', Date.now().toString());

    try {
      await addDoc(collection(db, 'blog'), {
        title: newPost.title,
        content: newPost.content,
        imageUrl: newPost.imageUrl,
        authorId: user.uid,
        authorEmail: user.email || 'Anonymous',
        isAdminPost: isAdmin,
        createdAt: serverTimestamp()
      });
      
      try {
        await addDoc(collection(db, 'notifications'), {
          title: `Bài viết mới: ${newPost.title}`,
          message: `${user.email?.split('@')[0] || 'Một thành viên'} vừa đăng một bài viết mới trên Blog.`,
          link: '/blog',
          createdAt: serverTimestamp()
        });
      } catch (notifErr) {
        console.error("Error adding notification:", notifErr);
      }

      if (isAdmin && user) {
        await addDoc(collection(db, 'system_updates'), {
          action: 'Tạo mới',
          entity: 'Bài viết',
          details: `Tiêu đề: ${newPost.title}`,
          adminEmail: user.email,
          adminId: user.uid,
          timestamp: serverTimestamp(),
        });
      }

      setIsAddModalOpen(false);
      setNewPost({ title: '', content: '', imageUrl: '' });
    } catch (error) {
      console.error("Error adding post:", error);
    }
  };

  const handleDeletePost = async (postId: string, postTitle: string) => {
    try {
      await deleteDoc(doc(db, 'blog', postId));
      if (isAdmin && user) {
        await addDoc(collection(db, 'system_updates'), {
          action: 'Xóa',
          entity: 'Bài viết',
          details: `Tiêu đề: ${postTitle}`,
          adminEmail: user.email,
          adminId: user.uid,
          timestamp: serverTimestamp(),
        });
      }
      setDeleteConfirmId(null);
    } catch (error) {
      console.error("Error deleting post:", error);
    }
  };

  const handleUpdatePost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPost || !editingPost.title.trim()) return;

    if (!canEditPost(editingPost)) {
      alert("Đã hết thời gian 30 phút để chỉnh sửa bài viết này.");
      setEditingPost(null);
      return;
    }

    try {
      await updateDoc(doc(db, 'blog', editingPost.id), {
        title: editingPost.title,
        content: editingPost.content,
        imageUrl: editingPost.imageUrl,
        updatedAt: serverTimestamp()
      });
      if (isAdmin && user) {
        await addDoc(collection(db, 'system_updates'), {
          action: 'Cập nhật',
          entity: 'Bài viết',
          details: `Tiêu đề: ${editingPost.title}`,
          adminEmail: user.email,
          adminId: user.uid,
          timestamp: serverTimestamp(),
        });
      }
      setEditingPost(null);
    } catch (error) {
      console.error("Error updating post:", error);
    }
  };

  const formatDate = (timestamp: any) => {
    if (!timestamp) return '';
    const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
    if (isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
  };

  const canEditPost = (post: any) => {
    if (isAdmin) return true;
    if (post.authorId !== user?.uid) return false;
    if (!post.createdAt) return false;
    
    const postDate = post.createdAt.toDate ? post.createdAt.toDate() : new Date(post.createdAt);
    if (isNaN(postDate.getTime())) return false;
    
    const now = new Date();
    const diffInMinutes = (now.getTime() - postDate.getTime()) / (1000 * 60);
    return diffInMinutes <= 30;
  };

  return (
    <div className="max-w-4xl mx-auto space-y-8">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold mb-2">Blog & Cập nhật</h1>
          <p className="text-slate-500 dark:text-slate-400">Thông tin mới nhất, thông báo và chia sẻ.</p>
        </div>
        <div className="flex items-center gap-4">
          {isAdmin && (
            <button
              onClick={togglePublicPosting}
              className="flex items-center gap-2 px-3 py-2 bg-slate-100 dark:bg-slate-800 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
            >
              <div className="text-sm font-medium">Bật đăng bài công khai:</div>
              {allowPublicPosting ? (
                <ToggleRight className="w-6 h-6 text-green-500" />
              ) : (
                <ToggleLeft className="w-6 h-6 text-slate-400" />
              )}
            </button>
          )}
          {(isAdmin || allowPublicPosting) && (
            <button
              onClick={() => setIsAddModalOpen(true)}
              className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl font-medium transition-colors"
            >
              <Plus className="w-5 h-5" /> Viết bài mới
            </button>
          )}
        </div>
      </div>

      <div className="space-y-8">
        {posts.map(post => (
          <article id={`post-${post.id}`} key={post.id} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl overflow-hidden shadow-sm hover:shadow-md transition-shadow scroll-mt-24">
            {post.imageUrl && (
              <div className="w-full bg-slate-100 dark:bg-slate-800 border-b border-slate-100 dark:border-slate-800">
                <img src={post.imageUrl} alt={post.title} loading="lazy" decoding="async" className="w-full max-h-[600px] object-contain" referrerPolicy="no-referrer" />
              </div>
            )}
            <div className="p-6 sm:p-8">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-4 text-sm">
                  {post.isAdminPost ? (
                    <div className="flex items-center gap-1.5 font-medium text-purple-600 dark:text-purple-400 bg-purple-50 dark:bg-purple-900/20 px-3 py-1 rounded-full">
                      <ShieldCheck className="w-4 h-4" />
                      <span>Admin</span>
                    </div>
                  ) : post.authorEmail ? (
                    <div className="flex items-center gap-1.5 font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/20 px-3 py-1 rounded-full">
                      <UserIcon className="w-4 h-4" />
                      <span>{post.authorEmail.split('@')[0]}</span>
                    </div>
                  ) : null}

                  <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
                    <Calendar className="w-4 h-4" />
                    {formatDate(post.createdAt)}
                  </div>
                </div>
                {(isAdmin || post.authorId === user?.uid) && (
                  <div className="flex items-center gap-2">
                    {canEditPost(post) && (
                      <button onClick={() => setEditingPost(post)} className="text-blue-500 hover:text-blue-600 p-2 rounded-lg hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors" title="Chỉnh sửa bài viết">
                        <Edit2 className="w-4 h-4" />
                      </button>
                    )}
                    <button onClick={() => setDeleteConfirmId(post.id)} className="text-red-500 hover:text-red-600 p-2 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors" title="Xóa bài viết">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
              <h2 className={`text-2xl font-bold ${post.content?.trim() ? 'mb-4' : 'mb-2'}`}>{post.title}</h2>
              {post.content?.trim() && (
                <div className="prose dark:prose-invert max-w-none text-slate-600 dark:text-slate-300">
                  <Markdown
                    remarkPlugins={[remarkGfm, remarkBreaks]}
                    components={{
                      a: ({ node, ...props }) => {
                        if (props.href && isImageUrl(props.href)) {
                          return <img src={props.href} alt="Blog image" loading="lazy" decoding="async" className="rounded-xl max-w-full h-auto my-4" referrerPolicy="no-referrer" />;
                        }
                        return <a {...props} target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline" />;
                      },
                      img: ({ node, ...props }) => (
                        <img {...props} loading="lazy" decoding="async" className="rounded-xl max-w-full h-auto my-4" referrerPolicy="no-referrer" />
                      )
                    }}
                  >
                    {post.content}
                  </Markdown>
                </div>
              )}
              <BlogInteractions postId={post.id} />
            </div>
          </article>
        ))}
        
        {posts.length > 0 && posts.length >= postLimit && (
          <div className="flex justify-center pt-4">
            <button
              onClick={() => setPostLimit(prev => prev + 10)}
              className="px-6 py-2.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl transition-colors font-medium text-sm border border-slate-200 dark:border-slate-700"
            >
              Tải thêm bài viết
            </button>
          </div>
        )}

        {posts.length === 0 && (
          <div className="text-center py-20 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800">
            <div className="w-16 h-16 bg-slate-100 dark:bg-slate-800 rounded-full flex items-center justify-center mx-auto mb-4">
              <ImageIcon className="w-8 h-8 text-slate-400" />
            </div>
            <h3 className="text-xl font-bold mb-2">Chưa có bài viết nào</h3>
            <p className="text-slate-500 dark:text-slate-400">Các thông báo và cập nhật mới sẽ xuất hiện ở đây.</p>
          </div>
        )}
      </div>

      {/* Add Post Modal */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-2xl p-6 shadow-xl border border-slate-200 dark:border-slate-800 max-h-[90vh] overflow-y-auto">
            <h3 className="text-xl font-bold mb-6">Viết bài mới</h3>
            <form onSubmit={handleAddPost} className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1">Tiêu đề</label>
                <input
                  type="text"
                  required
                  className="w-full px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl bg-transparent focus:ring-2 focus:ring-blue-500 outline-none"
                  value={newPost.title}
                  onChange={e => setNewPost({...newPost, title: e.target.value})}
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Ảnh bìa (Tùy chọn)</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="URL ảnh hoặc tải lên..."
                    className="flex-1 px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl bg-transparent focus:ring-2 focus:ring-blue-500 outline-none"
                    value={newPost.imageUrl}
                    onChange={e => setNewPost({...newPost, imageUrl: e.target.value})}
                  />
                  <label className="flex items-center justify-center gap-2 px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl cursor-pointer transition-colors text-sm font-medium shrink-0">
                    <ImageIcon className="w-4 h-4" /> Tải lên
                    <input 
                      type="file" 
                      accept="image/*" 
                      className="hidden" 
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        if (file.type === 'image/gif' && file.size > 700 * 1024) {
                          alert('Kích thước ảnh GIF quá lớn. Vui lòng chọn ảnh GIF dưới 700KB để đảm bảo lưu trữ.');
                          return;
                        } else if (file.size > 5 * 1024 * 1024) {
                          alert('Kích thước ảnh quá lớn. Vui lòng chọn ảnh dưới 5MB.');
                          return;
                        }
                        const reader = new FileReader();
                        reader.onloadend = () => {
                          if (file.type === 'image/gif') {
                            setNewPost({...newPost, imageUrl: reader.result as string});
                          } else {
                            const img = new Image();
                            img.onload = () => {
                              const canvas = document.createElement('canvas');
                              let w = img.width, h = img.height;
                              const MAX = 1200;
                              if (w > h && w > MAX) { h *= MAX/w; w = MAX; }
                              else if (h > MAX) { w *= MAX/h; h = MAX; }
                              canvas.width = w; canvas.height = h;
                              const ctx = canvas.getContext('2d');
                              ctx?.drawImage(img, 0, 0, w, h);
                              setNewPost({...newPost, imageUrl: canvas.toDataURL('image/webp', 0.8)});
                            };
                            img.src = reader.result as string;
                          }
                        };
                        reader.readAsDataURL(file);
                      }}
                    />
                  </label>
                </div>
                {newPost.imageUrl && newPost.imageUrl.startsWith('data:') && (
                  <div className="mt-2 relative inline-block">
                    <img src={newPost.imageUrl} alt="Preview" className="h-20 rounded-lg object-contain border border-slate-200 dark:border-slate-700" />
                    <button type="button" onClick={() => setNewPost({...newPost, imageUrl: ''})} className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full p-1"><X className="w-3 h-3" /></button>
                  </div>
                )}
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Nội dung (Tùy chọn)</label>
                <textarea
                  rows={8}
                  className="w-full px-4 py-3 border border-slate-200 dark:border-slate-700 rounded-xl bg-transparent focus:ring-2 focus:ring-blue-500 outline-none resize-none"
                  value={newPost.content}
                  onChange={e => setNewPost({...newPost, content: e.target.value})}
                  onPaste={(e) => {
                    const file = e.clipboardData?.files?.[0];
                    if (!file || !file.type.startsWith('image/')) return;
                    e.preventDefault();
                    if (file.type === 'image/gif' && file.size > 700 * 1024) {
                      alert('Kích thước ảnh GIF quá lớn. Vui lòng chọn GIF dưới 700KB.');
                      return;
                    } else if (file.size > 5 * 1024 * 1024) {
                      alert('Kích thước ảnh quá lớn. Vui lòng chọn ảnh dưới 5MB.');
                      return;
                    }
                    const reader = new FileReader();
                    reader.onloadend = () => {
                      if (file.type === 'image/gif') {
                        setNewPost({ ...newPost, content: newPost.content + `\n![image](${reader.result})\n` });
                      } else {
                        const img = new Image();
                        img.onload = () => {
                          const canvas = document.createElement('canvas');
                          let w = img.width, h = img.height;
                          const MAX = 1200;
                          if (w > h && w > MAX) { h *= MAX/w; w = MAX; }
                          else if (h > MAX) { w *= MAX/h; h = MAX; }
                          canvas.width = w; canvas.height = h;
                          const ctx = canvas.getContext('2d');
                          ctx?.drawImage(img, 0, 0, w, h);
                          const base64 = canvas.toDataURL('image/webp', 0.8);
                          setNewPost({ ...newPost, content: newPost.content + `\n![image](${base64})\n` });
                        };
                        img.src = reader.result as string;
                      }
                    };
                    reader.readAsDataURL(file);
                  }}
                  placeholder="Nhập nội dung... (Bạn có thể Ctrl+V ảnh trực tiếp vào đây)"
                ></textarea>
              </div>
              <div className="flex gap-3 pt-4">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(false)}
                  className="flex-1 px-4 py-3 border border-slate-200 dark:border-slate-700 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors font-medium"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="flex-1 px-4 py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-xl transition-colors font-medium"
                >
                  Đăng bài
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Post Modal */}
      {editingPost && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-2xl shadow-xl border border-slate-200 dark:border-slate-800 flex flex-col max-h-[90vh]">
            <div className="flex items-center justify-between p-6 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-xl font-bold">Chỉnh sửa bài viết</h3>
              <button 
                onClick={() => setEditingPost(null)}
                className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-full transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleUpdatePost} className="p-6 space-y-4 overflow-y-auto">
              <div>
                <label className="block text-sm font-medium mb-1">Tiêu đề</label>
                <input
                  type="text"
                  value={editingPost.title}
                  onChange={(e) => setEditingPost({ ...editingPost, title: e.target.value })}
                  className="w-full px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-900 focus:ring-2 focus:ring-blue-500 outline-none"
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Link ảnh bìa (không bắt buộc)</label>
                <input
                  type="url"
                  value={editingPost.imageUrl}
                  onChange={(e) => setEditingPost({ ...editingPost, imageUrl: e.target.value })}
                  placeholder="https://..."
                  className="w-full px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-900 focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Nội dung (Tùy chọn, hỗ trợ Markdown)</label>
                <textarea
                  value={editingPost.content || ''}
                  onChange={(e) => setEditingPost({ ...editingPost, content: e.target.value })}
                  className="w-full px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-900 h-64 focus:ring-2 focus:ring-blue-500 outline-none resize-none font-mono text-sm"
                />
              </div>
              <div className="flex justify-end gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditingPost(null)}
                  className="px-6 py-2 border border-slate-200 dark:border-slate-700 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors font-medium"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={!editingPost.title?.trim()}
                  className="px-6 py-2 bg-blue-600 text-white rounded-xl hover:bg-blue-700 transition-colors font-medium disabled:opacity-50"
                >
                  Cập nhật
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteConfirmId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-sm p-6 shadow-xl border border-slate-200 dark:border-slate-800 text-center">
            <div className="w-16 h-16 bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400 rounded-full flex items-center justify-center mx-auto mb-4">
              <Trash2 className="w-8 h-8" />
            </div>
            <h3 className="text-xl font-bold mb-2">Xóa bài viết?</h3>
            <p className="text-slate-500 dark:text-slate-400 mb-6">Bạn có chắc chắn muốn xóa bài viết này? Hành động này không thể hoàn tác.</p>
            <div className="flex gap-3">
              <button
                onClick={() => setDeleteConfirmId(null)}
                className="flex-1 px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors font-medium"
              >
                Hủy
              </button>
              <button
                onClick={() => {
                  const postToDelete = posts.find(p => p.id === deleteConfirmId);
                  if (postToDelete) handleDeletePost(deleteConfirmId, postToDelete.title);
                }}
                className="flex-1 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl transition-colors font-medium"
              >
                Xóa
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
