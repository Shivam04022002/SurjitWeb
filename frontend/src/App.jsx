import { BrowserRouter as Router, Routes, Route, Navigate, Outlet } from 'react-router-dom';
import { Suspense, lazy } from 'react';
import Navbar from './components/Navbar';
import Footer from './components/Footer';
import ScrollToTop from './components/ScrollToTop';
import PageViewTracker from './components/PageViewTracker';
import ActionTracker from './components/ActionTracker';
import PageLoader from './components/PageLoader';
import AdvertisementPopup from './components/AdvertisementPopup';
import './index.css';

const Home = lazy(() => import('./pages/Home'));
const About = lazy(() => import('./pages/About'));
const ProductsRedirect = lazy(() => import('./pages/ProductsRedirect'));
const ProductDetail = lazy(() => import('./pages/ProductDetail'));
const Contact = lazy(() => import('./pages/Contact'));
const Career = lazy(() => import('./pages/Career'));
const FAQs = lazy(() => import('./pages/FAQs'));
const LoanApplication = lazy(() => import('./pages/LoanApplication'));
const Blogs = lazy(() => import('./pages/Blogs'));
const BlogDetail = lazy(() => import('./pages/BlogDetail'));
const PrivacyPolicy = lazy(() => import('./pages/PrivacyPolicy'));
const RefundPolicy = lazy(() => import('./pages/RefundPolicy'));
const TermsAndConditions = lazy(() => import('./pages/TermsAndConditions'));
const NodalOfficer = lazy(() => import('./pages/NodalOfficer'));
const JobApply = lazy(() => import('./pages/JobApply'));
const JobDetail = lazy(() => import('./pages/JobDetail'));
const EventGallery = lazy(() => import('./pages/EventGallery'));
const Gallery = lazy(() => import('./pages/Gallery'));
const Reports = lazy(() => import('./pages/Reports'));
// Campaign landing page: its own chunk and its own layout.
const CampaignLoanApplication = lazy(() => import('./pages/campaign/CampaignLoanApplication'));

// The website's shell — navbar, footer and advertisement popup — around every
// page of the main site.
const SiteLayout = () => (
  <div className="app">
    <Navbar />
    <main className="main-content">
      <Suspense fallback={<PageLoader />}>
        <Outlet />
      </Suspense>
    </main>
    <Footer />
    {/* Mounted once in the shell, so the advertisement is requested once
        per visit rather than by each page. It renders nothing until a
        usable advertisement arrives. */}
    <AdvertisementPopup />
  </div>
);

function App() {
  return (
    <Router>
      <ScrollToTop />
      <PageViewTracker />
      <ActionTracker />
      <Routes>
        {/* Campaign landing pages stand alone: no site navigation, footer or
            advertisement popup to distract from completing the form. */}
        <Route
          path="/campaign/loan-application"
          element={<Suspense fallback={<PageLoader />}><CampaignLoanApplication /></Suspense>}
        />

        <Route element={<SiteLayout />}>
          <Route path="/" element={<Home />} />
          <Route path="/about" element={<About />} />
          {/* A product page is the only product UI. These two paths render
              nothing of their own — they resolve a category (or a legacy
              product slug) to a product URL and redirect. */}
          <Route path="/products" element={<ProductsRedirect />} />
          <Route path="/products/:categorySlug" element={<ProductsRedirect />} />
          <Route path="/products/:categorySlug/:productSlug" element={<ProductDetail />} />
          <Route path="/contact" element={<Contact />} />
          <Route path="/career" element={<Career />} />
          <Route path="/career/jobs/:id" element={<JobDetail />} />
          <Route path="/faqs" element={<FAQs />} />
          <Route path="/loan-application" element={<LoanApplication />} />
          <Route path="/blogs" element={<Blogs />} />
          <Route path="/blogs/:id" element={<BlogDetail />} />
          <Route path="/privacy-policy" element={<PrivacyPolicy />} />
          <Route path="/refund-policy" element={<RefundPolicy />} />
          <Route path="/terms-and-conditions" element={<TermsAndConditions />} />
          <Route path="/nodal-officer" element={<NodalOfficer />} />
          <Route path="/apply-job/:jobTitle" element={<JobApply />} />
          <Route path="/gallery" element={<Gallery />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/gallery/:albumId" element={<EventGallery />} />
          {/* Kept so links and bookmarks made before the gallery moved off
              the Career page still resolve. */}
          <Route path="/career/gallery/:eventId" element={<EventGallery />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </Router>
  );
}

export default App;
