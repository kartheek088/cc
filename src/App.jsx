import { Route, Routes } from 'react-router-dom';
import { Guard, Snow } from './components/UI.jsx';
import Home from './pages/Home.jsx';
import { Login, Register, ResetPassword } from './pages/Auth.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Admin from './admin/Admin.jsx';

export default function App() {
  return (
    <>
      <Snow />
      <div className="relative z-10">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route
            path="/dashboard/*"
            element={
              <Guard>
                <Dashboard />
              </Guard>
            }
          />
          <Route
            path="/admin/*"
            element={
              <Guard admin>
                <Admin />
              </Guard>
            }
          />
          <Route path="*" element={<Home />} />
        </Routes>
      </div>
    </>
  );
}
