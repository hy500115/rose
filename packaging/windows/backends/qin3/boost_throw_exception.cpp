#include <boost/throw_exception.hpp>

namespace boost
{
BOOST_NORETURN void throw_exception(std::exception const& exception)
{
    throw exception;
}

BOOST_NORETURN void throw_exception(
    std::exception const& exception,
    boost::source_location const&)
{
    throw exception;
}
}
